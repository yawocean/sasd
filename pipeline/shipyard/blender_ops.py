"""Runs inside Blender's Python (the bpy module). One operation per process.
usage: blender_ops.py OP ARGS_JSON RESULT_JSON
"""
import json, math, sys
import bpy


def clean():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def link(obj, coll):
    coll.objects.link(obj)
    return obj


def build(spec_path, out):
    spec = json.load(open(spec_path))
    clean()
    scene = bpy.context.scene
    scene.render.fps = 24
    coll = bpy.data.collections.new(spec["collection"])
    scene.collection.children.link(coll)

    # Subdivided box, origin at the bottom centre.
    n, (sx, sy, sz) = spec["subdivisions"], spec["size"]
    verts, faces = [], []

    def face(origin, u, v):
        start = len(verts)
        for j in range(n + 1):
            for i in range(n + 1):
                verts.append([origin[k] + u[k] * i / n + v[k] * j / n for k in range(3)])
        for j in range(n):
            for i in range(n):
                a = start + j * (n + 1) + i
                faces.append((a, a + 1, a + n + 2, a + n + 1))

    x, y = sx / 2, sy / 2
    face((-x, -y, 0), (0, sy, 0), (sx, 0, 0))
    face((-x, -y, sz), (sx, 0, 0), (0, sy, 0))
    face((-x, -y, 0), (sx, 0, 0), (0, 0, sz))
    face((x, -y, 0), (0, sy, 0), (0, 0, sz))
    face((x, y, 0), (-sx, 0, 0), (0, 0, sz))
    face((-x, y, 0), (0, -sy, 0), (0, 0, sz))
    mesh = bpy.data.meshes.new(spec["name"])
    mesh.from_pydata(verts, [], faces)
    uv = mesh.uv_layers.new(name="UVMap")
    for loop in mesh.loops:
        co = mesh.vertices[loop.vertex_index].co
        uv.data[loop.index].uv = ((co.x + co.y) / max(sx, sy), co.z / sz)
    body = link(bpy.data.objects.new(spec["name"], mesh), coll)

    img = bpy.data.images.new(spec["name"] + "_tex", 8, 8, alpha=True)
    a, b = spec["colors"]
    img.pixels = [c for p in range(64) for c in (a if (p + p // 8) % 2 else b)]
    img.pack()
    mat = bpy.data.materials.new(spec["name"] + "_mat")
    mat.use_nodes = True
    tex = mat.node_tree.nodes.new("ShaderNodeTexImage")
    tex.image = img
    tex.interpolation = "Closest"
    mat.node_tree.links.new(tex.outputs["Color"], mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
    mesh.materials.append(mat)

    arm = bpy.data.armatures.new(spec["name"] + "_rig")
    rig = link(bpy.data.objects.new(spec["name"] + "_rig", arm), coll)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    for bone in spec["bones"]:
        eb = arm.edit_bones.new(bone["id"])
        eb.head, eb.tail = bone["head"], bone["tail"]
        if bone.get("parent"):
            eb.parent = arm.edit_bones[bone["parent"]]
    bpy.ops.object.mode_set(mode="OBJECT")
    body.parent = rig
    mod = body.modifiers.new("rig", "ARMATURE")
    mod.object = rig
    body.vertex_groups.new(name=spec["bones"][-1]["id"]).add(list(range(len(verts))), 1.0, "REPLACE")

    anim = spec["animation"]
    pb = rig.pose.bones[spec["bones"][-1]["id"]]
    scene.frame_start, scene.frame_end = 1, anim["frames"]
    rig.animation_data_create()
    rig.animation_data.action = bpy.data.actions.new(anim["name"])
    for frame, h in ((1, 0.0), (anim["frames"] // 2, anim["bob"]), (anim["frames"], anim.get("end_offset", 0.0))):
        pb.location = (0, h, 0)
        pb.keyframe_insert("location", frame=frame)
    scene.frame_set(1)
    body.scale = spec.get("object_scale", [1, 1, 1])
    bpy.ops.wm.save_as_mainfile(filepath=out, compress=False)
    return {}


def open_asset(path):
    if path.endswith(".blend"):
        bpy.ops.wm.open_mainfile(filepath=path)
    else:  # export is judged by what a clean scene receives
        clean()
        bpy.context.scene.render.fps = 24
        bpy.ops.import_scene.gltf(filepath=path)


def r(x):
    x = float(x)
    return round(x, 6) + 0.0 if math.isfinite(x) else str(x)


def inspect(path):
    open_asset(path)
    scene = bpy.context.scene
    # The glTF importer adds helper shapes for bones; they are not asset content.
    helpers = {b.custom_shape for o in scene.objects if o.type == "ARMATURE" for b in o.pose.bones if b.custom_shape}
    objs = sorted((o for o in bpy.data.objects if o not in helpers), key=lambda o: o.name)
    facts = {"objects": [], "bones": [], "animations": [], "textures": [], "materials": []}
    for o in objs:
        rec = {"name": o.name, "type": o.type, "collections": sorted(c.name for c in o.users_collection),
               "location": [r(v) for v in o.matrix_world.translation],
               "scale": [r(v) for v in o.scale], "finite": all(math.isfinite(v) for row in o.matrix_world for v in row)}
        facts["objects"].append(rec)
        if o.type == "MESH":
            o.data.calc_loop_triangles()
            rec["triangles"] = len(o.data.loop_triangles)
            zs = [(o.matrix_world @ v.co) for v in o.data.vertices]
            rec["bounds"] = [[r(min(p[k] for p in zs)) for k in range(3)], [r(max(p[k] for p in zs)) for k in range(3)]]
            for m in o.data.materials:
                facts["materials"].append(m.name)
                facts["textures"] += [n.image.name for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and n.image]
        if o.type == "ARMATURE":
            facts["bones"] += [{"id": b.name, "parent": b.parent.name if b.parent else None} for b in o.data.bones]
            ad = o.animation_data
            actions = list(bpy.data.actions)
            for act in actions:
                ad.action = act
                if act.slots:
                    ad.action_slot = act.slots[0]
                start, end = (int(round(v)) for v in act.frame_range)
                poses = []
                for f in (start, end):
                    scene.frame_set(f)
                    poses.append([v for b in o.pose.bones for row in b.matrix_basis for v in row])
                facts["animations"].append({"name": act.name, "frames": end - start + 1,
                                            "loop_error": r(max(abs(a - b) for a, b in zip(*poses)))})
    facts["bones"].sort(key=lambda b: b["id"])
    for k in ("textures", "materials"):
        facts[k] = sorted(set(facts[k]))
    return facts


def export(blend, out):
    open_asset(blend)
    bpy.ops.export_scene.gltf(filepath=out, export_format="GLB")
    return {}


def preview(asset, out):
    open_asset(asset)
    scene = bpy.context.scene
    scene.frame_set(1)
    cam = link(bpy.data.objects.new("_cam", bpy.data.cameras.new("_cam")), scene.collection)
    cam.location, cam.rotation_euler = (3.2, -3.2, 2.6), (math.radians(63), 0, math.radians(45))
    sun = link(bpy.data.objects.new("_sun", bpy.data.lights.new("_sun", "SUN")), scene.collection)
    sun.rotation_euler, sun.data.energy = (math.radians(45), 0, math.radians(20)), 3
    scene.camera = cam
    for o in scene.objects:
        if o.type == "MESH" and o.name.startswith("Icosphere"):
            o.hide_render = True
    scene.render.engine = "CYCLES"
    scene.cycles.device, scene.cycles.samples, scene.cycles.seed = "CPU", 8, 0
    scene.render.resolution_x = scene.render.resolution_y = 256
    scene.render.filepath = out
    bpy.ops.render.render(write_still=True)
    return {}


def pixeldiff(a, b):
    x, y = (bpy.data.images.load(p) for p in (a, b))
    if tuple(x.size) != tuple(y.size):
        return {"mean": 1.0}
    px, py = list(x.pixels), list(y.pixels)
    return {"mean": sum(abs(i - j) for i, j in zip(px, py)) / len(px)}


if __name__ == "__main__":
    op, args, result = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3]
    value = {"build": build, "inspect": inspect, "export": export, "preview": preview, "pixeldiff": pixeldiff}[op](*args)
    value = {**value, "blender": bpy.app.version_string, "build_hash": bpy.app.build_hash.decode()} if op != "inspect" else value
    json.dump(value, open(result, "w"), sort_keys=True, allow_nan=False)
