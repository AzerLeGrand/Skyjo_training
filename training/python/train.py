"""Training loop of the neural AI ("Pito le robot").

Usage (from the project root, see training/README.md):
    python training/python/train.py
Settings: training/config.default.yml + training/config.yml. Everything goes into
training/runs/<run>/:
    data/warmup/          warm-up games (selfplay.warmup.strategy), played once
    data/cycle-NNNN/      self-play games of cycle N, played with the model of cycle N
    models/cycle-NNNN.*   model of cycle N (+ .check.json, PyTorch outputs for the Node check)
    checkpoint.pt         network and optimizer, saved after each training step
    state.json            next step to run: a stopped run resumes there with the same command
    progress.csv          one line per cycle: losses, speed, measured strength
Cycle N: learn (warm-up data first, then the most recent self-play cycles) -> export the model
-> self-play with it -> measure it against the levels of the evaluation section.
"""
import csv
import json
import os
import random
import shutil
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

import settings as settings_mod
from dataset import DataError, concat, load_folder, read_meta
from export import node_check, write_check, write_model
from model import SkyjoNet

ROOT = settings_mod.ROOT
SELFPLAY = settings_mod.TRAINING_DIR / "selfplay"
CSV_FIELDS = ["cycle", "date", "records", "lossWin", "lossAux", "selfplayGames", "selfplaySeconds",
              "msPerDecision", "quickVs", "quickWinRate", "quickCiLow", "quickCiHigh",
              "fullVs", "fullWinRate", "fullCiLow", "fullCiHigh"]


def log(msg):
    print(f"[{datetime.now().strftime('%H:%M:%S')}] {msg}", flush=True)


def run_node(args):
    """Run a Node script of training/selfplay from the project root; stop on failure."""
    res = subprocess.run(["node", *args], cwd=ROOT)
    if res.returncode != 0:
        raise RuntimeError(f"node {' '.join(args)} failed (code {res.returncode})")


class Run:
    """Folders and saved state of a training run."""

    def __init__(self, s):
        self.s = s
        self.t = s["training"]
        self.dir = settings_mod.TRAINING_DIR / "runs" / self.t["run"]
        self.data = self.dir / "data"
        self.models = self.dir / "models"
        self.state_file = self.dir / "state.json"
        self.checkpoint = self.dir / "checkpoint.pt"
        self.csv = self.dir / "progress.csv"
        self.dir.mkdir(parents=True, exist_ok=True)
        dev = self.t["device"]
        if dev == "auto":
            dev = "cuda" if torch.cuda.is_available() else "cpu"
        if dev == "cuda" and not torch.cuda.is_available():
            raise RuntimeError("training.device is cuda but PyTorch sees no graphics card (see training/README.md)")
        self.device = torch.device(dev)

    # -------------------------------------------------------------- state
    def load_state(self):
        if self.state_file.exists():
            return json.loads(self.state_file.read_text(encoding="utf-8"))
        return {"cycle": 0, "step": "warmup", "best": None}

    def save_state(self, state):
        tmp = self.state_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, self.state_file)

    def model_file(self, cycle):
        return self.models / f"cycle-{cycle:04d}"

    def cycle_data(self, cycle):
        return self.data / f"cycle-{cycle:04d}"

    # -------------------------------------------------------------- network
    def new_network(self, spec):
        torch.manual_seed(self.t["seed"])
        net = SkyjoNet(spec, self.s["network"]["hidden"]).to(self.device)
        opt = torch.optim.AdamW(net.parameters(), lr=self.t["learningRate"], weight_decay=self.t["weightDecay"])
        return net, opt

    def load_network(self, spec):
        net, opt = self.new_network(spec)
        if self.checkpoint.exists():
            ck = torch.load(self.checkpoint, map_location=self.device, weights_only=False)
            if ck["spec"] != spec or ck["hidden"] != self.s["network"]["hidden"]:
                raise RuntimeError(f"{self.checkpoint} was made with another encoding or network size: "
                                   "use another training.run name to start a new run")
            net.load_state_dict(ck["net"])
            opt.load_state_dict(ck["opt"])
        return net, opt

    def save_network(self, net, opt, cycle):
        tmp = self.checkpoint.with_suffix(".tmp")
        torch.save({"net": net.state_dict(), "opt": opt.state_dict(), "spec": net.spec,
                    "hidden": net.hidden, "cycle": cycle}, tmp)
        os.replace(tmp, self.checkpoint)


def finished(folder):
    return (Path(folder) / "meta.json").exists()


def selfplay(run, out, extra):
    """Play training games into out (an unfinished folder from a stopped run is redone)."""
    if finished(out):
        return read_meta(out)
    if Path(out).exists():
        shutil.rmtree(out)
    run_node([str(SELFPLAY / "run.js"), "--out", str(out), *extra])
    return read_meta(out)


def train_epochs(run, net, opt, data, epochs):
    """Learn from data (dict of numpy arrays). Returns the mean losses of the last epoch."""
    t = run.t
    dev = run.device
    cats = torch.from_numpy(data["cats"]).to(dev)
    dense = torch.from_numpy(data["dense"]).to(dev)
    target = torch.from_numpy(data["target"]).to(dev)
    diff = torch.from_numpy(data["roundDiff"] / t["roundDiffScale"]).to(dev)
    in_round = torch.from_numpy(~data["roundOver"]).to(dev)
    n = len(target)
    bs = t["batchSize"]
    net.train()
    for epoch in range(epochs):
        perm = torch.randperm(n, device=dev)
        sum_win = sum_aux = 0.0
        batches = 0
        for start in range(0, n, bs):
            idx = perm[start:start + bs]
            out = net(cats[idx], dense[idx])
            loss_win = F.binary_cross_entropy_with_logits(out[:, 0], target[idx])
            mask = in_round[idx]
            loss_aux = F.mse_loss(out[mask, 1], diff[idx][mask]) if mask.any() else out.sum() * 0
            loss = t["winWeight"] * loss_win + t["roundDiffWeight"] * loss_aux
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            sum_win += loss_win.item()
            sum_aux += loss_aux.item()
            batches += 1
        log(f"  epoch {epoch + 1}/{epochs}: win loss {sum_win / batches:.4f}, round points loss {sum_aux / batches:.4f}")
    return sum_win / batches, sum_aux / batches


def window_folders(run, cycle):
    """Data used to learn at cycle N: warm-up (first cycles) and the most recent self-play cycles."""
    t = run.t
    folders = [run.cycle_data(c) for c in range(max(0, cycle - t["window"]), cycle)]
    folders = [f for f in folders if finished(f)]
    warm = run.data / "warmup"
    if finished(warm) and cycle <= t["warmup"]["keepCycles"]:
        folders.insert(0, warm)
    return folders


def evaluate(run, model_file, kind, cycle):
    """Strength of the cycle's model against the level of evaluation.<kind>, or None if not due."""
    e = run.s["evaluation"][kind]
    if e["every"] == 0 or (cycle + 1) % e["every"] != 0:
        return None
    out = run.dir / "eval" / f"cycle-{cycle:04d}-{kind}.json"
    out.parent.mkdir(exist_ok=True)
    if not out.exists():
        run_node([str(SELFPLAY / "evaluate.js"), "--model", str(model_file), "--vs", e["opponent"],
                  "--games", str(e["games"]), "--json", str(out)])
    return json.loads(out.read_text(encoding="utf-8"))


def write_csv(run, row):
    new = not run.csv.exists()
    with open(run.csv, "a", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=CSV_FIELDS)
        if new:
            w.writeheader()
        w.writerow({k: row.get(k, "") for k in CSV_FIELDS})


def main():
    s = settings_mod.load()
    run = Run(s)
    t = run.t
    random.seed(t["seed"])
    np.random.seed(t["seed"])
    log(f"Run {t['run']} in {run.dir}, device {run.device}"
        + (f" ({torch.cuda.get_device_name(0)})" if run.device.type == "cuda" else ""))
    state = run.load_state()
    lam = t["lambda"]
    warm_games = s["selfplay"]["warmup"]["games"]
    row = {}

    while t["cycles"] == 0 or state["cycle"] < t["cycles"]:
        c = state["cycle"]
        step = state["step"]
        if step == "warmup":
            if warm_games > 0:
                log(f"Warm-up: {warm_games} games ({s['selfplay']['warmup']['strategy']})")
                selfplay(run, run.data / "warmup", ["--warmup", "--games", str(warm_games)])
            state["step"] = "train"
            run.save_state(state)
            continue

        if step == "train":
            folders = window_folders(run, c)
            if not folders and c > 0:
                raise DataError("no training data for this cycle")
            if folders:
                meta = read_meta(folders[0])
                parts = [load_folder(f, lam)[1] for f in folders]
                data = concat(parts)
                net, opt = run.load_network(meta["encoder"])
                epochs = t["warmup"]["epochs"] if c == 0 else t["epochs"]
                log(f"Cycle {c}: learning from {len(data['target'])} positions "
                    f"({', '.join(f.name for f in folders)}), {epochs} epochs")
                row["lossWin"], row["lossAux"] = train_epochs(run, net, opt, data, epochs)
                row["records"] = len(data["target"])
            else:
                # No warm-up: the first model is the untrained network (random play)
                log("Cycle 0: no warm-up data, starting from an untrained network")
                spec = json.loads(subprocess.run(["node", str(SELFPLAY / "spec.js")], cwd=ROOT,
                                                 capture_output=True, text=True, check=True).stdout)
                net, opt = run.load_network(spec)
                data = None
            run.save_network(net, opt, c)
            file = run.model_file(c)
            write_model(net, file, t["roundDiffScale"], {"name": f"{t['run']} cycle {c}", "cycle": c,
                                                          "training": {"network": s["network"], "lambda": lam}})
            if data is not None:
                check = write_check(net, file, data, t["roundDiffScale"], run.device)
                node_check(file, check)
            state["step"] = "selfplay"
            run.save_state(state)
            continue

        if step == "selfplay":
            log(f"Cycle {c}: self-play with {run.model_file(c).name}")
            meta = selfplay(run, run.cycle_data(c), ["--model", str(run.model_file(c)), "--cycle", str(c)])
            row.update(selfplayGames=meta["games"], selfplaySeconds=meta["speed"]["seconds"],
                       msPerDecision=round(meta["speed"]["msPerDecision"] or 0, 2))
            state["step"] = "evaluate"
            run.save_state(state)
            continue

        if step == "evaluate":
            for kind in ("quick", "full"):
                r = evaluate(run, run.model_file(c), kind, c)
                if r:
                    row.update({f"{kind}Vs": r["vs"], f"{kind}WinRate": round(r["winRate"], 4),
                                f"{kind}CiLow": round(r["ciLow"], 4), f"{kind}CiHigh": round(r["ciHigh"], 4)})
                    log(f"Cycle {c}: {100 * r['winRate']:.1f} % against {r['vs']} "
                        f"({100 * r['ciLow']:.1f} - {100 * r['ciHigh']:.1f} %)")
                    if kind == "quick" and (state["best"] is None or r["winRate"] > state["best"]["winRate"]):
                        state["best"] = {"cycle": c, "winRate": r["winRate"], "vs": r["vs"]}
            row.update(cycle=c, date=datetime.now().isoformat(timespec="seconds"))
            write_csv(run, row)
            row = {}
            state["cycle"] = c + 1
            state["step"] = "train"
            run.save_state(state)
            if state["best"]:
                b = state["best"]
                log(f"Best model so far: cycle {b['cycle']} ({100 * b['winRate']:.1f} % against {b['vs']})")
            continue

        raise RuntimeError(f"unknown step in {run.state_file}: {step}")
    log(f"Done: {t['cycles']} cycles")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nStopped. Run the same command again to resume where it stopped.")
        sys.exit(130)
    except (settings_mod.SettingsError, DataError, RuntimeError) as err:
        print(f"Error: {err}", file=sys.stderr)
        sys.exit(1)
