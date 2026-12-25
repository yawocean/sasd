"""Lint rules. Each rule ships with a good and a bad control; a rule that cannot
tell them apart reports INCONCLUSIVE instead of PASS."""
import copy
from . import util


def _meshes(f):
    return [o for o in f["objects"] if o["type"] == "MESH"]


def _bad(asset, field, expected, actual, fix):
    return {"asset": asset, "field": field, "expected": expected, "actual": actual, "fix": fix}


def names(f, c):
    allowed = set(c["objects"])
    out = [_bad(o["name"], "name", sorted(allowed), o["name"], "rename the object or publish a new contract version")
           for o in f["blend"]["objects"] if o["name"] not in allowed]
    out += [_bad(o["name"], "collections", c["collection"], o["collections"], f"move into {c['collection']}")
            for o in f["blend"]["objects"] if o["collections"] != [c["collection"]]]
    return out + [_bad(n, "objects", "present", "missing", "add it") for n in allowed - {o["name"] for o in f["blend"]["objects"]}]


def origin(f, c):
    return [_bad(o["name"], "bounds.min.z", 0, o["bounds"][0][2], "put the origin at the bottom centre")
            for o in _meshes(f["blend"]) if abs(o["bounds"][0][2]) > 1e-4]


def mesh_budget(f, c):
    n = sum(o["triangles"] for o in _meshes(f["blend"]))
    return [] if 0 < n <= c["max_triangles"] else [_bad("*", "triangles", f"1..{c['max_triangles']}", n, "reduce subdivisions")]


def materials(f, c):
    return [_bad("*", k, ">=1", 0, f"assign {k}") for k in ("materials", "textures") if not f["blend"][k]]


def bones(f, c):
    want = sorted(c["bones"])
    return [_bad("rig", f"{s}.bone_ids", want, [b["id"] for b in f[s]["bones"]], "match the published bone IDs")
            for s in ("blend", "glb") if [b["id"] for b in f[s]["bones"]] != want]


def finite(f, c):
    return [_bad(o["name"], "matrix_world", "finite", "non-finite", "reset the transform")
            for s in ("blend", "glb") for o in f[s]["objects"] if not o["finite"]]


def anim(f, c):
    a = c["animation"]
    got = {x["name"]: x for x in f["blend"]["animations"]}
    x = got.get(a["name"])
    if not x:
        return [_bad("rig", "animation", a["name"], sorted(got), "create the action")]
    out = [] if x["frames"] == a["frames"] else [_bad(a["name"], "frames", a["frames"], x["frames"], "fix the frame range")]
    if x["loop_error"] > a["loop_tolerance"]:
        out.append(_bad(a["name"], "loop_error", f"<={a['loop_tolerance']}", x["loop_error"], "make last pose equal first"))
    return out


def roundtrip(f, c):
    out = []
    for key, pick in (("triangles", lambda s: sum(o["triangles"] for o in _meshes(s))),
                      ("bone_ids", lambda s: [b["id"] for b in s["bones"]]),
                      ("textures", lambda s: len(s["textures"])), ("animations", lambda s: len(s["animations"]))):
        if pick(f["blend"]) != pick(f["glb"]):
            out.append(_bad("asset.glb", key, pick(f["blend"]), pick(f["glb"]), "fix export settings"))
    return out


def scale_applied(f, c):
    return [_bad(o["name"], "scale", [1, 1, 1], o["scale"], "apply scale (Ctrl+A > Scale) or set object_scale to 1")
            for o in f["blend"]["objects"] if any(abs(v - 1) > 1e-5 for v in o["scale"])]


RULES = {r.__name__: r for r in (names, origin, mesh_budget, materials, bones, finite, anim, roundtrip, scale_applied)}

_CONTRACT = {"objects": ["a", "a_rig"], "collection": "C", "max_triangles": 100, "bones": ["root"],
             "animation": {"name": "idle", "frames": 10, "loop_tolerance": 0.001}}
_SCENE = {"objects": [{"name": "a", "type": "MESH", "collections": ["C"], "scale": [1, 1, 1], "finite": True,
                       "triangles": 12, "bounds": [[0, 0, 0], [1, 1, 1]]},
                      {"name": "a_rig", "type": "ARMATURE", "collections": ["C"], "scale": [1, 1, 1], "finite": True}],
          "bones": [{"id": "root", "parent": None}], "materials": ["m"], "textures": ["t"],
          "animations": [{"name": "idle", "frames": 10, "loop_error": 0.0}]}
_GOOD = {"blend": _SCENE, "glb": copy.deepcopy(_SCENE)}


def _breaker(name):
    f = copy.deepcopy(_GOOD)
    s = f["blend"]
    {"names": lambda: s["objects"][0].update(name="Cube.001"),
     "origin": lambda: s["objects"][0].update(bounds=[[0, 0, -1], [1, 1, 1]]),
     "mesh_budget": lambda: s["objects"][0].update(triangles=101),
     "materials": lambda: s.update(textures=[]),
     "bones": lambda: s.update(bones=[{"id": "Bone", "parent": None}]),
     "finite": lambda: s["objects"][0].update(finite=False),
     "anim": lambda: s.update(animations=[{"name": "idle", "frames": 10, "loop_error": 0.5}]),
     "roundtrip": lambda: s["objects"][0].update(triangles=13),
     "scale_applied": lambda: s["objects"][0].update(scale=[2, 2, 2])}[name]()
    return f


def load_rules():
    rules = util.load(util.HOME / "rules.json")
    extra = util.state_dir() / "proposed_rules.json"
    if extra.exists():
        for k, v in util.load(extra).items():
            rules.setdefault(k, {**v, "level": "report-only"})  # proposals can never add a required gate
    return rules


def evaluate(facts, contract):
    results = []
    for name, meta in sorted(load_rules().items()):
        fn = RULES[name]
        controls = {"positive": fn(_GOOD, _CONTRACT) == [], "negative": bool(fn(_breaker(name), _CONTRACT))}
        failures = fn(facts, contract)
        status = "INCONCLUSIVE" if not all(controls.values()) else ("FAIL" if failures else "PASS")
        results.append({"criterion": name, "rule_version": meta["version"], "level": meta["level"],
                        "status": status, "controls": controls, "failures": failures})
    return results
