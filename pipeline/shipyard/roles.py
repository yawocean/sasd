"""Resolve requested model labels against the provider. Never substitute."""
import json, os, urllib.request
from . import util


def provider_models():
    key = os.environ.get("ANTHROPIC_API_KEY")
    if not key:
        return None
    req = urllib.request.Request("https://api.anthropic.com/v1/models?limit=100",
                                 headers={"x-api-key": key, "anthropic-version": "2023-06-01"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return [(m["display_name"], m["id"]) for m in json.load(r)["data"]]
    except (OSError, ValueError, KeyError):
        return None


def resolve(models=None):
    models = provider_models() if models is None else models
    out = {}
    for role, want in util.load(util.HOME / "roles.json").items():
        if models is None:
            out[role] = {**want, "status": "UNVERIFIED: no provider configured", "model_id": None}
            continue
        hits = [i for name, i in models if name.removeprefix("Claude ").startswith(want["label"])]
        out[role] = {**want, "model_id": hits[0] if hits else None,
                     "status": "available" if hits else "UNAVAILABLE: not offered by provider",
                     "effort_status": "UNVERIFIED: model list does not report effort options"}
    return out
