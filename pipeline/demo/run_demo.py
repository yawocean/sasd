"""Acceptance demo in a throwaway sandbox repo. Never touches your real project.
Workers here are SCRIPTED stand-ins for the model builders: no model is called.
usage: python demo/run_demo.py [OUTPUT_DIR]
"""
import json, os, shutil, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="shipyard-demo-")).resolve()
if OUT.exists() and any(OUT.iterdir()):
    sys.exit(f"{OUT} is not empty; give a new directory")
OUT.mkdir(parents=True, exist_ok=True)
os.environ["SHIPYARD_STATE"] = str(OUT / "state")
os.environ.pop("ANTHROPIC_API_KEY", None)

from shipyard import util, engine, evidence, gate, lessons, scheduler, worktrees  # noqa: E402

SPEC = {"name": "crate", "collection": "Props", "size": [1, 1, 1], "subdivisions": 1,
        "colors": [[0.55, 0.3, 0.1, 1], [0.85, 0.6, 0.25, 1]],
        "bones": [{"id": "root", "head": [0, 0, 0], "tail": [0, 0, 0.5]},
                  {"id": "lid", "parent": "root", "head": [0, 0, 0.5], "tail": [0, 0, 1]}],
        "animation": {"name": "idle", "frames": 24, "bob": 0.1}}
CONTRACT = {"version": 1, "objects": ["crate", "crate_rig"], "collection": "Props", "max_triangles": 500,
            "bones": ["root", "lid"], "animation": {"name": "idle", "frames": 24, "loop_tolerance": 0.001}}
RECIPE = {"name": "crate-export", "version": 1, "inputs": {"spec": "assets/crate.json", "contract": "contracts/crate.json"},
          "steps": ["build", "inspect_blend", "export", "inspect_glb", "preview"], "timeout_s": 600,
          "resources": {"cpu": 1, "mem_mb": 1500}}
SCOPE = ["assets/", "contracts/", "recipes/"]
report = []


def say(title, ok, detail=""):
    report.append((title, ok, detail))
    print(f"[{'ok' if ok else 'BROKEN'}] {title} {detail}", flush=True)


def put(root, rel, obj):
    util.write_json(Path(root) / rel, obj)


def proof(task, tree, base):
    d = OUT / "proofs" / task
    evidence.produce(task, tree, "recipes/crate.json", base, d)
    return d


repo, trees = OUT / "repo", OUT / "trees"
repo.mkdir()
util.git(repo, "init", "-q", "-b", "main")
for k, v in (("user.name", "demo"), ("user.email", "demo@example.invalid"), ("commit.gpgsign", "false")):
    util.git(repo, "config", k, v)
put(repo, "assets/crate.json", SPEC)
put(repo, "contracts/crate.json", CONTRACT)
base = worktrees.commit(repo, "base: asset spec and contract v1")

# 1. two workers in parallel from one base
tasks = worktrees.plan([{"id": "asset", "owns": ["assets/"]}, {"id": "recipe", "owns": ["recipes/"]}])
paths = {t["id"]: worktrees.create(repo, trees, t["id"], base) for t in tasks}
sched = scheduler.Scheduler()
for t in tasks:
    sched.request(f"build-{t['id']}", f"work/{t['id']}", cpu=1, mem_mb=1500)


def asset_worker():
    put(paths["asset"], "assets/crate.json", {**SPEC, "size": [1.2, 1.2, 1.0]})


def recipe_worker():
    put(paths["recipe"], "recipes/crate.json", RECIPE)


with ThreadPoolExecutor(2) as pool:
    for f in [pool.submit(asset_worker), pool.submit(recipe_worker)]:
        f.result()
for t in tasks:
    worktrees.commit(paths[t["id"]], f"{t['id']} work")
    stray = worktrees.out_of_scope(paths[t["id"]], base, t["owns"])
    say(f"worker '{t['id']}' stayed in scope", not stray, str(stray or ""))
sched.stop()

# 2. integrate, prove the real export loads, admit (report-only)
cand = worktrees.integrate(repo, trees, "integration", "main", ["work/asset", "work/recipe"])
d = proof("integration", cand, base)
result = gate.admit(repo, "main", d, cand, SCOPE)
say("combined export loads in clean scene; gate report-only", result["decision"] == "WOULD_MERGE",
    f"{result['decision']} {result['reasons']}")
say("main untouched", util.git(repo, "rev-parse", "main") == base)

# 3. replay with models off and no network
a = engine.run(cand / "recipes/crate.json", cand, OUT / "replay/a")
b = engine.run(cand / "recipes/crate.json", cand, OUT / "replay/b", use_cache=False)
cmp = engine.compare(a, b)
say("replay without models gives same result", all(cmp.values()) and b["model_calls"] == 0,
    f"{cmp} network_isolated={b['network_isolated']}")

# 4. proof from the wrong commit
v = evidence.review(d, base)
say("proof from wrong commit rejected", v["verdict"] != "PASS", f"{v['verdict']}: {v['problems']}")

# 5. two branches that pass alone and fail together
shutil.rmtree(OUT / "replay")
util.git(repo, "update-ref", "refs/heads/sandbox-next", util.git(cand, "rev-parse", "HEAD"))
nbase = util.git(repo, "rev-parse", "sandbox-next")
dense = worktrees.create(repo, trees, "dense", nbase)
tight = worktrees.create(repo, trees, "tight", nbase)
put(dense, "assets/crate.json", {**SPEC, "subdivisions": 5})
put(tight, "contracts/crate.json", {**CONTRACT, "version": 2, "max_triangles": 100})
for name, tree in (("dense", dense), ("tight", tight)):
    worktrees.commit(tree, name)
    got = gate.admit(repo, "sandbox-next", proof(name, tree, nbase), tree, SCOPE)
    # 'tight' edits an accepted contract: its checks pass, but the owner must approve it.
    want = "EXCEPTION" if name == "tight" else "WOULD_MERGE"
    say(f"branch '{name}' passes alone", got["decision"] == want, got["decision"])
both = worktrees.integrate(repo, trees, "both", "sandbox-next", ["work/dense", "work/tight"])
got = gate.admit(repo, "sandbox-next", proof("both", both, nbase), both, SCOPE)
say("combined candidate blocked", got["decision"] == "BLOCKED", str(got["reasons"]))

# 6. repeated mistake becomes a lint (report-only)
bad_tree = worktrees.create(repo, trees, "scaled", nbase)
put(bad_tree, "assets/crate.json", {**SPEC, "object_scale": [2, 2, 2]})
worktrees.commit(bad_tree, "unapplied scale")
bad_dir = proof("scaled", bad_tree, nbase)
for attempt in ("first", "second"):
    key, item = lessons.log("scale is applied", f"object_scale=2 ({attempt})", "unapplied object scale", 30,
                            "lint scale_applied")


def facts(packet_dir):
    return {s: util.load(packet_dir / "artifacts" / f"inspect_{s}.json") for s in ("blend", "glb")}


good = facts(d)
outcome = lessons.propose("scale_applied", key, facts(bad_dir), good, [good, facts(OUT / "proofs/tight")],
                          util.load(cand / "contracts/crate.json"))
say("repeat mistake became a report-only lint", all(outcome.values()) and item["count"] == 2, str(outcome))
again = evidence.produce("scaled-again", bad_tree, "recipes/crate.json", nbase, OUT / "proofs/scaled-again")
row = next(c for c in again["criteria"] if c["criterion"] == "scale_applied")
say("new lint names asset, field and fix", row["status"] == "FAIL" and row["level"] == "report-only",
    json.dumps(row["failures"][0]))

# 7. VM lease expiry (simulated clock; no real VM on this host)
now = [0.0]
s = scheduler.Scheduler(OUT / "state/lease.json", clock=lambda: now[0],
                        cap={"cpu": 4, "mem_mb": 16000, "gpu": 0, "vram_mb": 0, "vms": 2})
s.request("opus-vm", "work/opus", kind="vm", cpu=2, mem_mb=4000)
waiting = s.request("queued-job", "work/other", cpu=4, mem_mb=1000)
now[0] = 599
early = s.tick()
now[0] = 600
late = s.tick()
say("unstarted 50% VM reservation expires to the queue",
    waiting == "queued" and early["queued-job"] == "queued" and late == {"opus-vm": "expired", "queued-job": "granted"},
    f"{late} (simulated VM and clock)")

# 8. quiet render keeps its lease; stop preserves checkpoint (real processes)
QUIET = "import sys,time\nfor i in range(1,10000):\n open(sys.argv[1],'w').write(str(i)); time.sleep(0.2)\n"
CKPT = ("import sys,time\nfrom pathlib import Path\nsys.path.insert(0,sys.argv[1])\nfrom shipyard import util\n"
        "util.atomic_write(sys.argv[2], 'frame 1\\n')\n"
        "open(sys.argv[3],'w').write('1')\n"
        "Path(sys.argv[2]+'.partial').write_text('fram')\ntime.sleep(600)\n")
now[0] = 0.0
s = scheduler.Scheduler(OUT / "state/live.json", clock=lambda: now[0],
                        cap={"cpu": 3, "mem_mb": 8000, "gpu": 0, "vram_mb": 0, "vms": 2})
s.request("render", "work/render", cpu=1, mem_mb=100)
s.request("sim-vm", "work/anim", kind="vm", cpu=1, mem_mb=100)
prog, ck, mark = OUT / "render.progress", OUT / "checkpoint.txt", OUT / "vm.progress"
s.start("render", [sys.executable, "-c", QUIET, str(prog)], prog)
s.start("sim-vm", [sys.executable, "-c", CKPT, str(HERE), str(ck), str(mark)], mark, checkpoint=ck)
while not mark.exists() or not Path(str(ck) + ".partial").exists():
    time.sleep(0.05)
for t in (600, 1200):
    time.sleep(0.6)
    now[0] = t
    states = s.tick()
job = util.load(s.path)["jobs"]["render"]
say("quiet but progressing render keeps lease", states["render"] == "running" and not job.get("stalled"))
before = util.digest(ck)
s.stop("work/anim")
say("stopping VM job keeps last valid checkpoint", util.digest(ck) == before and ck.read_text() == "frame 1\n",
    "(simulated VM: local process)")
left = s.pause_all()
say("pause all stops everything", not any(scheduler.alive(j["pid"]) for j in util.load(s.path)["jobs"].values()), str(left))

util.atomic_write(OUT / "REPORT.md", "# Demo report\n\n" + "".join(
    f"- {'✅' if ok else '❌'} {t} {x}\n" for t, ok, x in report))
print(f"\n{sum(ok for _, ok, _ in report)}/{len(report)} held. Output: {OUT}")
sys.exit(0 if all(ok for _, ok, _ in report) else 1)
