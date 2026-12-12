"""Export a network to the model format read by JavaScript (models/README.md), and copy a model
of a run into models/ for the application.

Usage (from the project root):
    python training/python/export.py --run pito --cycle 12 --id pito-v1
copies training/runs/pito/models/cycle-0012.json/.bin to models/pito-v1.json/.bin, then
checks it with Node (training/selfplay/check-model.js).
"""
import argparse
import json
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import torch

from settings import ROOT, TRAINING_DIR

MODEL_FORMAT = "skyjo-net"
MODEL_VERSION = 1
CHECK_SAMPLES = 32


def write_model(net, file, round_diff_scale, info):
    """Write <file>.json and <file>.bin. Returns the description written."""
    file = Path(file)
    file.parent.mkdir(parents=True, exist_ok=True)
    weights = net.export_weights()
    sizes = [net.spec["inputSize"]] + [w.shape[1] for w, _ in weights]
    meta = {
        "format": MODEL_FORMAT,
        "version": MODEL_VERSION,
        "encoder": net.spec,
        "layers": sizes,
        "heads": ["win", "roundDiff"],
        "roundDiffScale": round_diff_scale,
        "createdAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        **info,
    }
    with open(str(file) + ".bin", "wb") as f:
        for w, b in weights:
            f.write(w.numpy().astype("<f4").tobytes())
            f.write(b.numpy().astype("<f4").tobytes())
    Path(str(file) + ".json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    return meta


def write_check(net, file, data, round_diff_scale, device):
    """PyTorch outputs for a few training records (<file>.check.json), for check-model.js."""
    n = min(CHECK_SAMPLES, len(data["target"]))
    idx = np.linspace(0, len(data["target"]) - 1, n).astype(int)
    cats = torch.from_numpy(data["cats"][idx]).to(device)
    dense = torch.from_numpy(data["dense"][idx]).to(device)
    net.eval()
    with torch.no_grad():
        out = net(cats, dense).double().cpu().numpy()
    samples = [{
        "cats": data["cats"][i].tolist(),
        "dense": [float(x) for x in data["dense"][i]],
        "win": float(1 / (1 + np.exp(-o[0]))),
        "roundDiff": float(o[1] * round_diff_scale),
    } for i, o in zip(idx, out)]
    path = Path(str(file) + ".check.json")
    path.write_text(json.dumps({"samples": samples}) + "\n", encoding="utf-8")
    return path


def node_check(file, check_file):
    """Run check-model.js: JavaScript must give the same outputs as PyTorch."""
    cmd = ["node", str(TRAINING_DIR / "selfplay" / "check-model.js"), str(file), str(check_file)]
    res = subprocess.run(cmd, cwd=ROOT)
    if res.returncode != 0:
        raise RuntimeError("the JavaScript computation of the exported model differs from PyTorch")


def main():
    parser = argparse.ArgumentParser(description="Copy a model of a training run into models/")
    parser.add_argument("--run", required=True, help="run name (folder training/runs/<run>)")
    parser.add_argument("--cycle", required=True, type=int, help="cycle whose model is copied")
    parser.add_argument("--id", required=True, help="model id in models/ (e.g. pito-v1)")
    args = parser.parse_args()
    src = TRAINING_DIR / "runs" / args.run / "models" / f"cycle-{args.cycle:04d}"
    if not Path(str(src) + ".json").exists():
        sys.exit(f"No model {src}.json")
    dst = ROOT / "models" / args.id
    for ext in (".json", ".bin"):
        shutil.copyfile(str(src) + ext, str(dst) + ext)
    check = Path(str(src) + ".check.json")
    if check.exists():
        node_check(dst, check)
    print(f"Model copied to {dst}.json / .bin")


if __name__ == "__main__":
    main()
