# Shipyard: proof-driven Blender pipeline (MVP)

A model may propose, the Python engine executes, independent evidence decides.
This is the deterministic half. **No model is called anywhere in this code.**

## Set up

    ./setup.sh                                  # .venv with Blender 5.2.6 LTS (bpy from PyPI), Python 3.13
    .venv/bin/python -m shipyard.cli doctor     # what this host can and cannot enforce
    .venv/bin/python -m unittest -q tests.test_core
    .venv/bin/python demo/run_demo.py /tmp/demo # acceptance demo in a throwaway repo (new or empty directory)

## Commands (`python -m shipyard.cli ...`)

| command | does |
|---|---|
| `plan`, `dry-run RECIPE --repo R` | validate and show steps, input digests, resources; runs nothing |
| `run RECIPE --repo R --out D` | execute, cached on input digests and tool versions |
| `verify RECIPE --repo R --base REF --out D` | signed proof packet, `summary.md`, independent verdict |
| `evidence D --commit SHA` | re-judge a packet; wrong commit, stale or altered is not PASS |
| `replay RECIPE --repo R` | rerun without cache, compare with tolerances |
| `status`, `watchdog [--loop]`, `pause-all`, `resume`, `stop BRANCH`, `takeover BRANCH` | scheduler controls |
| `exceptions`, `digest` | owner queue and summary |
| `models` | resolve role labels against the provider; never substitutes |

## Editable settings

- `config.json`: merge mode (ships as `report-only`, auto-merge unapproved), low-risk and protected paths,
  host headroom, VM overhead, lease timing, comparison tolerances, tool pins.
- `rules.json`: lint level (`required` / `report-only`). Promoting a proposed rule means the owner adds it here.
- `roles.json`: requested model and effort per role.

## Proof packet

Run the demo, then read `<dir>/proofs/integration/summary.md` and `packet.json`.
Failing example: `<dir>/proofs/both/summary.md`.

## What "same result" means (`crate-export`)

Inspected facts: exact structure, names and counts; floats within `float_tol`.
Preview: mean pixel difference within `pixel_mean_tol`, same pinned runner.
`.blend` / `.glb` bytes are not compared. Blender is not assumed bit-for-bit deterministic.

## Not built yet

- Model orchestration: lead chat, task graph, briefs, worker and reviewer agents, token/cost tracking.
  `roles.json` records intent only. The demo's "workers" are scripted.
- VM pool: no guest images, mounts, snapshots, import broker or cursor. VM jobs are bookkeeping.
- Merge queue and branch protection. `gate.py` uses a compare-and-swap ref update, only in `auto` mode.
- CLI `run` / `verify` do not reserve through the scheduler, and nothing starts the watchdog for you.
  Exits free capacity at the next `tick()`.
- Side-by-side review for animation feel, before/after clips, FBX export, external textures.

## Not enforceable on a single-user host

Workers run as the same OS user as the runner, so the signing key, cache, policy and rules can be
altered by a hostile process. Real separation needs the runner on its own user or machine, plus
protected branches. RAM reservations are not capped. `doctor` lists the rest.
