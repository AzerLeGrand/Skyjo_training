"""Training data written by training/selfplay/run.js, and the learning targets.

A data folder holds shard-*.bin files of fixed-size records and a meta.json describing their
layout (training/selfplay/records.js). Records of a game follow each other in play order.

Target of a record (TD(lambda), see training.lambda): the records of a game form a chain of
positions, each seen by the player who just played. Going backwards from the end:
    G(last) = final result of the game for that player
    G(t)    = (1 - lambda) * V(t+1) + lambda * G(t+1)
where V(t+1) is the network's value of the next record when the game was played, both turned
into the point of view of record t's player (1 - x when the next record is the other player's).
If the next record was reached by an exploration move, G(t) = V(t+1) (the rest of the game does
not follow the network's choices). Warm-up games have no network value: G(t) = G(t+1).
The second record of a round-over pair (TWIN) gets 1 - the target of the first.

The round points head (opponent's round score - mine) gets the same kind of target, inside each
round: the last position of a round gets the real round points, the earlier ones mix the network's
estimate for the next position (sign changed when it is the other player's) and the target of the
next position. Round-over records have no round points target.
"""
import json
from pathlib import Path

import numpy as np

_TYPES = {"uint8": "u1", "uint16": "<u2", "uint32": "<u4", "float32": "<f4"}


class DataError(Exception):
    """Missing or inconsistent training data."""


def record_dtype(meta):
    """numpy dtype of a record, from meta.json."""
    rec = meta["record"]
    names, formats, offsets = [], [], []
    for f in rec["fields"]:
        t = _TYPES[f["type"]]
        names.append(f["name"])
        formats.append((t, (f["count"],)) if f["name"] in ("cats", "dense") else t)
        offsets.append(f["offset"])
    return np.dtype({"names": names, "formats": formats, "offsets": offsets, "itemsize": rec["size"]})


def read_meta(folder):
    """meta.json of a finished data folder (run.js writes it last)."""
    path = Path(folder) / "meta.json"
    if not path.exists():
        raise DataError(f"{folder}: no meta.json (unfinished self-play?)")
    meta = json.loads(path.read_text(encoding="utf-8"))
    if meta.get("format") != "skyjo-selfplay" or meta.get("version") != 1:
        raise DataError(f"{folder}: unknown data format")
    return meta


def td_targets(rec, flags, lam):
    """Learning targets of the records of one data folder (see the module description)."""
    if np.isnan(rec["pred"]).all():
        return rec["outcome"].astype(np.float32)  # warm-up games: the final result (fast path)
    n = len(rec)
    target = np.empty(n, dtype=np.float32)
    seat, pred, outcome, game = rec["seat"], rec["pred"], rec["outcome"], rec["game"]
    explored = (rec["flags"] & flags["EXPLORED"]) != 0
    twin = (rec["flags"] & flags["TWIN"]) != 0
    nxt = -1  # index of the next record in the chain (same game), -1 at the end of a game
    for t in range(n - 1, -1, -1):
        if twin[t]:
            continue
        if nxt < 0 or game[nxt] != game[t]:
            target[t] = outcome[t]
        else:
            same = seat[nxt] == seat[t]
            g = target[nxt] if same else 1.0 - target[nxt]
            p = pred[nxt]
            if np.isnan(p):
                target[t] = g
            else:
                v = p if same else 1.0 - p
                target[t] = v if explored[nxt] else (1.0 - lam) * v + lam * g
        nxt = t
    # Twins: the record just before is the same round-over state for the other player
    idx = np.nonzero(twin)[0]
    target[idx] = 1.0 - target[idx - 1]
    return target


def td_diff_targets(rec, flags, lam):
    """Round points targets (see the module description); 0 for round-over records."""
    if np.isnan(rec["predDiff"]).all():  # warm-up games: the real round points (fast path)
        over = (rec["flags"] & flags["ROUND_OVER"]) != 0
        return np.where(over, 0, rec["roundDiff"]).astype(np.float32)
    n = len(rec)
    target = np.zeros(n, dtype=np.float32)
    seat, pred, actual, game = rec["seat"], rec["predDiff"], rec["roundDiff"], rec["game"]
    explored = (rec["flags"] & flags["EXPLORED"]) != 0
    over = (rec["flags"] & flags["ROUND_OVER"]) != 0
    nxt = -1  # next in-round record of the same round, -1 at the end of a round
    for t in range(n - 1, -1, -1):
        if over[t]:
            nxt = -1  # a round-over record closes the round before it
            continue
        if nxt < 0 or game[nxt] != game[t]:
            target[t] = actual[t]
        else:
            sign = 1.0 if seat[nxt] == seat[t] else -1.0
            g = sign * target[nxt]
            p = pred[nxt]
            if np.isnan(p):
                target[t] = g
            else:
                v = sign * p
                target[t] = v if explored[nxt] else (1.0 - lam) * v + lam * g
        nxt = t
    return target


def load_folder(folder, lam):
    """Records of a data folder with their targets.

    Returns (meta, dict of numpy arrays: cats uint16 (n, F), dense float32 (n, D), target,
    roundDiff, roundOver bool).
    """
    meta = read_meta(folder)
    dtype = record_dtype(meta)
    shards = sorted(Path(folder).glob("shard-*.bin"))
    if not shards:
        raise DataError(f"{folder}: no shard file")
    cats, dense, target, diff, over = [], [], [], [], []
    for path in shards:
        size = path.stat().st_size
        if size % dtype.itemsize:
            raise DataError(f"{path}: truncated file")
        rec = np.fromfile(path, dtype=dtype)
        # Play order inside each game (the shard is written game after game, in order)
        rec = rec[np.lexsort((rec["ply"], rec["game"]))]
        cats.append(rec["cats"])
        dense.append(rec["dense"])
        target.append(td_targets(rec, meta["flags"], lam))
        diff.append(td_diff_targets(rec, meta["flags"], lam))
        over.append((rec["flags"] & meta["flags"]["ROUND_OVER"]) != 0)
    data = {
        "cats": np.concatenate(cats),
        "dense": np.concatenate(dense),
        "target": np.concatenate(target),
        "roundDiff": np.concatenate(diff),
        "roundOver": np.concatenate(over),
    }
    return meta, data


def concat(parts):
    """Concatenate the data dicts of several folders."""
    return {k: np.concatenate([p[k] for p in parts]) for k in parts[0]}
