#!/bin/bash
# Create pipeline/.venv with the pinned Blender module. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")"
[ -x .venv/bin/python ] || python3.13 -m venv .venv
.venv/bin/python -m pip install -q -r requirements.lock
.venv/bin/python -c "import bpy; print('blender', bpy.app.version_string)"
