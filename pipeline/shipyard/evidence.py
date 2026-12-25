"""The trusted runner writes the packet; the reviewer reads only the packet and contract."""
import hashlib, hmac, os, secrets
from pathlib import Path
from . import util, engine, checks


def _key():
    p = util.state_dir() / "runner.key"
    if not p.exists():
        util.atomic_write(p, secrets.token_bytes(32))
        os.chmod(p, 0o600)
    return p.read_bytes()


def sign(packet):
    body = {k: v for k, v in packet.items() if k != "signature"}
    return hmac.new(_key(), util.canon(body).encode(), hashlib.sha256).hexdigest()


def policy_digest():
    return util.digest_bytes((util.HOME / "config.json").read_bytes() + util.canon(checks.load_rules()).encode())


def produce(task, repo, recipe, base, out, use_cache=True):
    """Check a committed, clean worktree and emit a signed packet."""
    repo, out = Path(repo).resolve(), Path(out).resolve()
    if util.git(repo, "status", "--porcelain"):
        raise RuntimeError(f"{repo} has uncommitted changes; a packet must describe one commit")
    candidate = util.git(repo, "rev-parse", "HEAD")
    record = engine.run(repo / recipe, repo, out / "artifacts", use_cache)
    contract_path = util.load(repo / recipe)["inputs"]["contract"]
    facts = {s: util.load(record["artifacts"][f"inspect_{s}"]) for s in ("blend", "glb")}
    packet = {"task": task, "base": base, "candidate": candidate, "recipe_path": recipe,
              "policy": policy_digest(), "runner_image": "local container (no VM image)",
              "fixtures": record["inputs"], "criteria": checks.evaluate(facts, util.load(repo / contract_path)),
              **{k: record[k] for k in ("recipe", "pins", "commands", "network_isolated", "model_calls")},
              "artifacts": {Path(p).name: util.digest(p) for p in record["artifacts"].values()}}
    packet["signature"] = sign(packet)
    util.write_json(out / "packet.json", packet)
    util.atomic_write(out / "summary.md", summary(packet))
    return packet


def summary(p):
    lines = [f"# Proof: {p['task']}", "",
             f"candidate `{p['candidate'][:12]}` on base `{p['base'][:12]}` · bpy {p['pins']['bpy']} · "
             f"suite {p['pins']['suite']} · model calls {p['model_calls']} · network isolated: {p['network_isolated']}",
             "", "| criterion | level | result | detail |", "|---|---|---|---|"]
    for c in p["criteria"]:
        detail = "; ".join(f"{f['asset']}.{f['field']} expected {f['expected']} got {f['actual']} → {f['fix']}"
                           for f in c["failures"]) or "—"
        lines.append(f"| {c['criterion']} v{c['rule_version']} | {c['level']} | {c['status']} | {detail} |")
    lines += ["", "Raw: [packet.json](packet.json) · [preview](artifacts/preview.png) · logs in `artifacts/*.log`",
              "", "A preview shows looks from one angle. It does not prove hierarchy, performance or taste.", ""]
    return "\n".join(lines)


def review(packet_dir, expected_candidate, rerun_repo=None):
    """Independent verdict. Anything missing, stale or altered is not PASS."""
    packet_dir = Path(packet_dir)
    p = util.load(packet_dir / "packet.json")
    problems = []
    if not hmac.compare_digest(p.get("signature", ""), sign(p)):
        problems.append("signature invalid: packet was not written by this runner or was edited")
    if p["candidate"] != expected_candidate:
        problems.append(f"wrong commit: proof is for {p['candidate'][:12]}, wanted {expected_candidate[:12]}")
    if p["policy"] != policy_digest():
        problems.append("stale: policy or rules changed since the run")
    if p["pins"] != engine.tool_pins():
        problems.append("stale: tool versions changed since the run")
    for name, want in p["artifacts"].items():
        matches = [f for f in (packet_dir / "artifacts").iterdir() if util.digest(f) == want]
        if not matches:
            problems.append(f"artifact missing or altered: {name} {want[:19]}")
    required = {n for n, m in checks.load_rules().items() if m["level"] == "required"}
    got = {c["criterion"]: c["status"] for c in p["criteria"]}
    problems += [f"skipped check: {n}" for n in sorted(required - set(got))]
    failed = [n for n in sorted(required) if got.get(n) == "FAIL"]
    unsure = [n for n in sorted(required) if got.get(n) == "INCONCLUSIVE"]
    if rerun_repo and not problems and not failed:
        fresh = engine.run(Path(rerun_repo) / p["recipe_path"], rerun_repo, packet_dir / "rerun", use_cache=False)
        first = {"artifacts": {k: str(packet_dir / "artifacts" / Path(v).name) for k, v in fresh["artifacts"].items()}}
        drift = [k for k, ok in engine.compare(first, fresh).items() if not ok]
        problems += [f"flake: clean rerun differs in {k}" for k in drift]
    verdict = "FAIL" if failed else ("INCONCLUSIVE" if problems or unsure else "PASS")
    return {"verdict": verdict, "failed": failed, "inconclusive": unsure, "problems": problems,
            "evidence": str(packet_dir / "summary.md")}
