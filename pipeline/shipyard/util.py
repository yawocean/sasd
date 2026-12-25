import hashlib, json, os, subprocess, tempfile
from pathlib import Path

HOME = Path(__file__).resolve().parent.parent


def state_dir():
    d = Path(os.environ.get("SHIPYARD_STATE", HOME / ".shipyard"))
    d.mkdir(parents=True, exist_ok=True)
    return d


def load(path):
    return json.loads(Path(path).read_text())


def canon(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), allow_nan=False)


def digest_bytes(b):
    return "sha256:" + hashlib.sha256(b).hexdigest()


def digest(path):
    return digest_bytes(Path(path).read_bytes())


def atomic_write(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".tmp-")
    with os.fdopen(fd, "wb") as f:
        f.write(data if isinstance(data, bytes) else data.encode())
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def write_json(path, obj):
    atomic_write(path, json.dumps(obj, indent=2, sort_keys=True) + "\n")


def event(kind, **fields):
    """Append to the log that feeds the exception queue and the digest."""
    with open(state_dir() / "events.jsonl", "a") as f:
        f.write(canon({"kind": kind, **fields}) + "\n")


def events():
    p = state_dir() / "events.jsonl"
    return [json.loads(l) for l in p.read_text().splitlines()] if p.exists() else []


def git(repo, *args, check=True):
    r = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)
    if check and r.returncode:
        raise RuntimeError(f"git {' '.join(args)}: {r.stderr.strip() or r.stdout.strip()}")
    return r.stdout.strip()
