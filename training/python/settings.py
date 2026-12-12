"""Training settings: training/config.default.yml merged with training/config.yml.

Same merge rules as the application (src/server/configMerge.js) for what this file uses:
mappings are merged key by key, any other value given in config.yml replaces the default.
The Node scripts validate their own sections (training/selfplay/settings.js).
"""
import os
from pathlib import Path

import yaml

TRAINING_DIR = Path(__file__).resolve().parent.parent
ROOT = TRAINING_DIR.parent
DEFAULTS = TRAINING_DIR / "config.default.yml"
PERSONAL = TRAINING_DIR / "config.yml"


class SettingsError(Exception):
    """Invalid or unreadable training settings."""


def _read(path, optional=False):
    try:
        text = Path(path).read_text(encoding="utf-8")
    except FileNotFoundError:
        if optional:
            return {}
        raise SettingsError(f"Cannot read {path}")
    data = yaml.safe_load(text)
    if data is None:
        return {}
    if not isinstance(data, dict):
        raise SettingsError(f"{path} must contain a YAML mapping at its root")
    return data


def merge(base, over):
    """Merge over into base (neither is modified)."""
    if isinstance(base, dict) and isinstance(over, dict):
        out = dict(base)
        for k, v in over.items():
            out[k] = merge(base.get(k), v)
        return out
    return over if over is not None else base


def _check(cond, path, expected):
    if not cond:
        raise SettingsError(f'Invalid training setting "{path}": expected {expected}')


def load():
    """Merged and validated settings (dict)."""
    personal = os.environ.get("SKYJO_TRAINING_CONFIG") or PERSONAL
    s = merge(_read(DEFAULTS), _read(personal, optional=True))
    t = s.get("training")
    _check(isinstance(t, dict), "training", "a mapping")
    _check(isinstance(t.get("run"), str) and t["run"].replace("-", "").replace("_", "").isalnum(),
           "training.run", "a name made of letters, digits, - and _")
    _check(t.get("device") in ("auto", "cuda", "cpu"), "training.device", "auto, cuda or cpu")
    for k in ("batchSize", "epochs", "window", "seed"):
        _check(isinstance(t.get(k), int) and t[k] >= (0 if k == "seed" else 1), f"training.{k}", "a positive integer")
    for k in ("learningRate", "roundDiffScale"):
        _check(isinstance(t.get(k), (int, float)) and t[k] > 0, f"training.{k}", "a number > 0")
    for k in ("weightDecay", "winWeight", "roundDiffWeight"):
        _check(isinstance(t.get(k), (int, float)) and t[k] >= 0, f"training.{k}", "a number >= 0")
    _check(isinstance(t.get("lambda"), (int, float)) and 0 <= t["lambda"] <= 1, "training.lambda", "a number in [0, 1]")
    w = t.get("warmup")
    _check(isinstance(w, dict) and isinstance(w.get("epochs"), int) and w["epochs"] >= 1,
           "training.warmup.epochs", "an integer >= 1")
    _check(isinstance(w.get("keepCycles"), int) and w["keepCycles"] >= 0, "training.warmup.keepCycles", "an integer >= 0")
    _check(isinstance(t.get("cycles"), int) and t["cycles"] >= 0, "training.cycles", "an integer >= 0")
    hidden = s.get("network", {}).get("hidden")
    _check(isinstance(hidden, list) and hidden and all(isinstance(n, int) and n >= 1 for n in hidden),
           "network.hidden", "a list of integers >= 1")
    ev = s.get("evaluation")
    _check(isinstance(ev, dict), "evaluation", "a mapping")
    for k in ("quick", "full"):
        e = ev.get(k)
        _check(isinstance(e, dict) and isinstance(e.get("every"), int) and e["every"] >= 0,
               f"evaluation.{k}.every", "an integer >= 0")
    wg = s.get("selfplay", {}).get("warmup", {}).get("games")
    _check(isinstance(wg, int) and wg >= 0, "selfplay.warmup.games", "an integer >= 0")
    return s
