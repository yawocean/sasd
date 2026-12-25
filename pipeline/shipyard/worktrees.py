"""One branch and worktree per worker, pinned to one base. Never force-cleans."""
from pathlib import Path
from . import util


def overlap(a, b):
    a, b = a.rstrip("/") + "/", b.rstrip("/") + "/"
    return a.startswith(b) or b.startswith(a)


def plan(tasks):
    """Reject two writers for one path (a .blend can have only one)."""
    seen = []
    for t in tasks:
        for path in t["owns"]:
            for other, op in seen:
                if other != t["id"] and overlap(path, op):
                    raise ValueError(f"path lock: {t['id']} and {other} both own {path}")
            seen.append((t["id"], path))
    return tasks


def create(repo, root, task_id, base):
    path = Path(root) / task_id
    util.git(repo, "worktree", "add", "-q", "-b", f"work/{task_id}", str(path), base)
    return path


def commit(worktree, message):
    util.git(worktree, "add", "-A")
    util.git(worktree, "commit", "-qm", message)
    return util.git(worktree, "rev-parse", "HEAD")


def changed(worktree, base):
    return util.git(worktree, "diff", "--name-only", base, "HEAD").splitlines()


def out_of_scope(worktree, base, owns):
    return [f for f in changed(worktree, base) if not any(overlap(f, o) for o in owns)]


def integrate(repo, root, name, target, branches):
    """Assemble a clean candidate on the current target, in dependency order."""
    path = create(repo, root, name, target)
    for b in branches:
        util.git(path, "merge", "-q", "--no-ff", "-m", f"integrate {b}", b)
    return path
