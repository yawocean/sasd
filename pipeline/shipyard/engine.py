"""Deterministic recipe runner. Contains no model client at all."""
import os, shutil, subprocess, sys, tempfile, time
from pathlib import Path
from . import util

OPS = Path(__file__).with_name("blender_ops.py")
# op -> (input argument kinds, output filename)
STEPS = {"build": ("build.blend", ["spec"]), "export": ("asset.glb", ["build"]),
         "inspect_blend": ("facts.json", ["build"]), "inspect_glb": ("facts.json", ["export"]),
         "preview": ("preview.png", ["export"])}


def validate(recipe):
    missing = {"name", "version", "inputs", "steps", "timeout_s", "resources"} - set(recipe)
    if missing:
        raise ValueError(f"recipe missing {sorted(missing)}")
    if not {"spec", "contract"} <= set(recipe["inputs"]):
        raise ValueError("recipe inputs need spec and contract")
    seen = {"spec"}
    for step in recipe["steps"]:
        if step not in STEPS:
            raise ValueError(f"unknown step {step!r}; known: {sorted(STEPS)}")
        if not set(STEPS[step][1]) <= seen:
            raise ValueError(f"step {step!r} runs before its inputs")
        seen.add(step)
    return recipe


def can_isolate():
    return shutil.which("unshare") is not None and subprocess.run(["unshare", "-n", "true"], capture_output=True).returncode == 0


def blender(op, args, timeout):
    """Run one Blender op with a scrubbed environment and, where possible, no network."""
    with tempfile.TemporaryDirectory() as tmp:
        result = Path(tmp) / "result.json"
        cmd = [sys.executable, "-I", str(OPS), op, util.canon(args), str(result)]
        if can_isolate():
            cmd = ["unshare", "-n", *cmd]
        env = {"PATH": os.environ["PATH"], "HOME": tmp, "PYTHONHASHSEED": "0"}
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=env, cwd=tmp)
        log = p.stdout + p.stderr
        if p.returncode or not result.exists():
            raise RuntimeError(f"blender {op} failed ({p.returncode}):\n{log[-2000:]}")
        return util.load(result), {"argv": ["blender_ops.py", op], "exit": p.returncode, "log": log}


def tool_pins():
    import importlib.metadata as md
    cfg = util.load(util.HOME / "config.json")["tools"]
    have = md.version("bpy")
    if have != cfg["bpy"]:
        raise RuntimeError(f"bpy {have} installed, config pins {cfg['bpy']}")
    return {"bpy": have, "suite": cfg["suite"], "ops": util.digest(OPS), "python": sys.version.split()[0]}


def run(recipe_path, repo, out, use_cache=True):
    repo, out = Path(repo).resolve(), Path(out).resolve()
    recipe = validate(util.load(recipe_path))
    pins = tool_pins()
    inputs = {k: repo / v for k, v in recipe["inputs"].items()}
    digests = {k: util.digest(v) for k, v in inputs.items()}
    cache = util.state_dir() / "cache"
    cache.mkdir(exist_ok=True)
    out.mkdir(parents=True, exist_ok=True)
    produced, keys, commands = {"spec": inputs["spec"]}, {"spec": digests["spec"]}, []
    for step in recipe["steps"]:
        filename, needs = STEPS[step]
        key = util.digest_bytes(util.canon([step, [keys[n] for n in needs], pins]).encode())[7:39]
        final = cache / key
        if not (use_cache and (final / filename).exists()):
            tmp = Path(tempfile.mkdtemp(dir=cache, prefix=".tmp-"))
            src = str(produced[needs[0]])
            op = step.split("_")[0]
            args = [src] if op == "inspect" else [src, str(tmp / filename)]
            started = time.time()
            value, cmd = blender(op, args, recipe["timeout_s"])
            if op == "inspect":
                util.write_json(tmp / filename, value)
            util.write_json(tmp / "step.json", {**cmd, "seconds": round(time.time() - started, 2)})
            if final.exists() and use_cache:
                shutil.rmtree(tmp)
            else:
                if final.exists():
                    shutil.rmtree(final)
                os.replace(tmp, final)  # a step is either complete or absent: restart-safe
            cached = False
        else:
            cached = True
        dest = out / f"{step}.{filename.split('.')[-1]}"
        shutil.copy(final / filename, dest)
        produced[step], keys[step] = dest, key
        info = util.load(final / "step.json")
        (out / f"{step}.log").write_text(info.pop("log"))
        commands.append({"step": step, "cached": cached, **info})
    return {"recipe": {"name": recipe["name"], "version": recipe["version"], "digest": util.digest(recipe_path)},
            "pins": pins, "inputs": digests, "commands": commands, "network_isolated": can_isolate(),
            "model_calls": 0, "artifacts": {k: str(v) for k, v in produced.items() if k != "spec"}}


def same(a, b, tol):
    """Exact for structure, names and counts; tolerance for floats."""
    if isinstance(a, float) or isinstance(b, float):
        return isinstance(a, (int, float)) and isinstance(b, (int, float)) and abs(a - b) <= tol
    if isinstance(a, dict):
        return isinstance(b, dict) and a.keys() == b.keys() and all(same(a[k], b[k], tol) for k in a)
    if isinstance(a, list):
        return isinstance(b, list) and len(a) == len(b) and all(same(x, y, tol) for x, y in zip(a, b))
    return a == b


def compare(run_a, run_b):
    tol = util.load(util.HOME / "config.json")["compare"]
    out = {}
    for name, path in run_a["artifacts"].items():
        other = run_b["artifacts"][name]
        if path.endswith(".json"):
            out[name] = same(util.load(path), util.load(other), tol["float_tol"])
        elif path.endswith(".png"):
            out[name] = blender("pixeldiff", [path, other], 120)[0]["mean"] <= tol["pixel_mean_tol"]
        # .blend and .glb bytes are not compared; their inspected facts are.
    return out
