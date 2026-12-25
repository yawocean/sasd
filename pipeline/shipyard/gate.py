"""The only code that can move a target branch."""
from . import util, evidence, worktrees


def admit(repo, target, packet_dir, candidate_repo, scope, config=None):
    cfg = (config or util.load(util.HOME / "config.json"))["merge"]
    candidate = util.git(candidate_repo, "rev-parse", "HEAD")
    head = util.git(repo, "rev-parse", target)
    packet = util.load(f"{packet_dir}/packet.json")
    verdict = evidence.review(packet_dir, candidate, rerun_repo=candidate_repo)
    reasons = list(verdict["problems"]) + [f"required check failed: {n}" for n in verdict["failed"]]
    reasons += [f"inconclusive: {n}" for n in verdict["inconclusive"]]
    contains = util.git(repo, "merge-base", head, candidate) == head
    if not contains or packet["base"] != head:
        reasons.append(f"target moved: {target} is {head[:12]}, proof was built on {packet['base'][:12]}; rebuild and rerun")
    files = util.git(repo, "diff", "--name-only", head, candidate).splitlines()
    reasons += [f"out of approved scope: {f}" for f in files if not any(worktrees.overlap(f, s) for s in scope)]
    exceptions = [f for f in files if any(worktrees.overlap(f, s) for s in cfg["protected_paths"])
                  or not any(worktrees.overlap(f, s) for s in cfg["low_risk_paths"])]
    # Editing or removing an accepted contract or recipe changes what "pass" means.
    moved = util.git(repo, "diff", "--name-only", "--no-renames", "--diff-filter=MD", head, candidate).splitlines()
    exceptions += [f for f in moved if f.startswith(("contracts/", "recipes/")) and f not in exceptions]
    if reasons:
        decision = "BLOCKED"
    elif exceptions:
        decision, reasons = "EXCEPTION", [f"needs owner: {f}" for f in exceptions]
    elif cfg["mode"] == "auto" and cfg["auto_merge_approved_by_owner"]:
        # compare-and-swap: fails if the target moved after the checks above
        util.git(repo, "update-ref", f"refs/heads/{target}", candidate, head)
        decision = "MERGED"
    else:
        decision = "WOULD_MERGE"
    result = {"decision": decision, "candidate": candidate, "target": head, "rollback_to": head, "reasons": reasons}
    util.event("gate", task=packet["task"], **result)
    return result
