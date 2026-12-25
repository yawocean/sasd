import argparse, json, shutil, sys, time
from pathlib import Path
from . import util, engine, evidence, scheduler, roles


def show(obj):
    print(json.dumps(obj, indent=2, default=str))


def doctor():
    checks = {"bpy": _try(lambda: engine.tool_pins()["bpy"]), "network_isolation": engine.can_isolate(),
              "kvm": Path("/dev/kvm").exists(), "gpu": shutil.which("nvidia-smi") is not None,
              "capacity": scheduler.capacity()}
    cannot = ["memory limits are bookkeeping only (CPU is pinned with affinity, RAM is not capped)",
              "workers run as the same OS user as the runner: signing key, policy and rules are not tamper-proof",
              "no branch protection or merge queue is configured by this tool",
              "no GUI Blender: no live viewport, real cursor or interactive screenshots (bpy module only)"]
    if not checks["kvm"]:
        cannot.append("no KVM: VM jobs are bookkeeping only; no guest isolation or clean snapshots")
    if not checks["gpu"]:
        cannot.append("no GPU: rendering is CPU Cycles; GPU jobs are refused")
    return {**checks, "cannot_enforce": cannot}


def _try(f):
    try:
        return f()
    except Exception as e:  # doctor reports problems instead of crashing on them
        return f"UNAVAILABLE: {e}"


def main(argv=None):
    ap = argparse.ArgumentParser(prog="shipyard")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("plan", "dry-run", "run", "verify", "replay"):
        p = sub.add_parser(name)
        p.add_argument("recipe", help="path inside --repo")
        p.add_argument("--repo", default=".")
        p.add_argument("--out", default="out")
        if name == "verify":
            p.add_argument("--base", required=True)
            p.add_argument("--task", default="manual")
    p = sub.add_parser("evidence")
    p.add_argument("packet_dir")
    p.add_argument("--commit", required=True)
    for name in ("stop", "takeover"):
        sub.add_parser(name).add_argument("branch")
    for name in ("doctor", "models", "status", "pause-all", "resume", "digest", "exceptions"):
        sub.add_parser(name)
    sub.add_parser("watchdog").add_argument("--loop", action="store_true")
    a = ap.parse_args(argv)

    if a.cmd in ("plan", "dry-run"):
        r = engine.validate(util.load(Path(a.repo) / a.recipe))
        show({"recipe": r["name"], "steps": r["steps"], "resources": r["resources"],
              "inputs": {k: util.digest(Path(a.repo) / v) for k, v in r["inputs"].items()},
              "executes": False, "model_calls": 0})
    elif a.cmd == "run":
        show(engine.run(Path(a.repo) / a.recipe, a.repo, a.out))
    elif a.cmd == "verify":
        evidence.produce(a.task, a.repo, a.recipe, util.git(a.repo, "rev-parse", a.base), a.out)
        v = evidence.review(a.out, util.git(a.repo, "rev-parse", "HEAD"), rerun_repo=a.repo)
        show(v)
        return 0 if v["verdict"] == "PASS" else 1
    elif a.cmd == "replay":
        first = engine.run(Path(a.repo) / a.recipe, a.repo, Path(a.out) / "a")
        second = engine.run(Path(a.repo) / a.recipe, a.repo, Path(a.out) / "b", use_cache=False)
        cmp = engine.compare(first, second)
        show({"same": cmp, "model_calls": 0, "network_isolated": second["network_isolated"]})
        return 0 if all(cmp.values()) else 1
    elif a.cmd == "evidence":
        v = evidence.review(a.packet_dir, a.commit)
        show(v)
        return 0 if v["verdict"] == "PASS" else 1
    elif a.cmd == "doctor":
        show(doctor())
    elif a.cmd == "models":
        show(roles.resolve())
    elif a.cmd == "exceptions":
        show([e for e in util.events() if e["kind"] == "exception" or e.get("decision") == "EXCEPTION"])
    elif a.cmd == "digest":
        ev = util.events()
        gates = [e for e in ev if e["kind"] == "gate"]
        show({"shipped": [e["task"] for e in gates if e["decision"] == "MERGED"],
              "would_ship": [e["task"] for e in gates if e["decision"] == "WOULD_MERGE"],
              "prevented": [{"task": e["task"], "reasons": e["reasons"]} for e in gates if e["decision"] == "BLOCKED"],
              "rules_proposed": [e["rule"] for e in ev if e["kind"] == "rule_proposed"]})
    else:
        s = scheduler.Scheduler()
        if a.cmd == "watchdog":
            show(s.tick())
            while a.loop:
                time.sleep(s.cfg["lease"]["watchdog_every_s"])
                show(s.tick())
        elif a.cmd == "status":
            show(util.load(s.path) if s.path.exists() else {"jobs": {}})
        elif a.cmd == "pause-all":
            show({"stopped": s.pause_all()})
        elif a.cmd == "resume":
            s.resume()
        elif a.cmd == "stop":
            show({"stopped": s.stop(a.branch)})
        elif a.cmd == "takeover":
            show({"stopped": s.takeover(a.branch)})
    return 0


if __name__ == "__main__":
    sys.exit(main())
