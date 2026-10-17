"""Search-free evaluation of an AZNet against exactly labeled positions.

The labeled set is book-format JSONL (see scripts/build_az_evalset.py): each
record has the position's cells, side to move, and every legal move's exact
P1-perspective margin. Grading matches black-hole-go BookEntry.ScoreMove:

  * regret  -- mover-perspective margin given up vs. the best move (points)
  * optimal -- regret == 0
  * flip    -- the move worsens the result class (win->draw/loss, draw->loss)

These metrics cost one batched forward pass, so they run every generation.
Search-based metrics come from black-hole-go/cmd/labeled_eval.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch

from black_hole.az_net import CELLS, VALUE_SCALE, AZNet, encode_obs, net_planes


@dataclass
class LabeledSet:
    cells: np.ndarray        # (N, 21) int8, signed piece values
    p1_to_move: np.ndarray   # (N,) int8
    ply: np.ndarray          # (N,) int16
    move_score: np.ndarray   # (N, 21) float32, P1-perspective margin; NaN = illegal
    score: np.ndarray        # (N,) float32, exact P1-perspective value

    def __len__(self) -> int:
        return len(self.ply)

    @property
    def persp(self) -> np.ndarray:
        return np.where(self.p1_to_move == 1, 1.0, -1.0).astype(np.float32)


def load_labeled(path: str | Path, perply: int | None = None) -> LabeledSet:
    """Load book-format records, keeping the first `perply` of each ply."""
    cells, p1, ply, move_score, score = [], [], [], [], []
    count: dict[int, int] = {}
    with open(path) as f:
        for line in f:
            e = json.loads(line)
            if not e.get("moves"):
                continue
            if perply is not None and count.get(e["ply"], 0) >= perply:
                continue
            count[e["ply"]] = count.get(e["ply"], 0) + 1
            ms = np.full(CELLS, np.nan, dtype=np.float32)
            for m in e["moves"]:
                ms[m["move"]] = m["score"]
            cells.append(e["cells"])
            p1.append(1 if e["next_move"] > 0 else 0)
            ply.append(e["ply"])
            move_score.append(ms)
            score.append(e["score"])
    return LabeledSet(
        cells=np.asarray(cells, dtype=np.int8),
        p1_to_move=np.asarray(p1, dtype=np.int8),
        ply=np.asarray(ply, dtype=np.int16),
        move_score=np.stack(move_score),
        score=np.asarray(score, dtype=np.float32),
    )


def margin_to_value(margin: np.ndarray, transform: str = "clip",
                    scale: float = VALUE_SCALE) -> np.ndarray:
    """Map a mover-perspective margin into net value space, matching Go's
    MCTSConfig.netValue (clip = shipped net, tanh = AlphaHole)."""
    x = margin / scale
    if transform == "tanh":
        return np.tanh(x)
    if transform == "clip":
        return np.clip(x, -1.0, 1.0)
    raise ValueError(f"unknown value transform {transform!r}")


def grade_moves(data: LabeledSet, moves: np.ndarray) -> dict[str, np.ndarray]:
    """Per-position regret / optimal / flip for chosen cell indices `moves`."""
    persp = data.persp
    chosen = persp * data.move_score[np.arange(len(data)), moves]
    if np.isnan(chosen).any():
        raise ValueError("graded an illegal move")
    opt = persp * data.score
    regret = np.maximum(opt - chosen, 0.0)
    return {
        "regret": regret,
        "optimal": regret == 0,
        "flip": np.sign(chosen) < np.sign(opt),
    }


@torch.no_grad()
def net_outputs(net: AZNet, data: LabeledSet, device: str = "cpu",
                batch: int = 4096) -> tuple[np.ndarray, np.ndarray]:
    """Raw policy logits (N, 21) and value-head outputs (N, 1), or (N, 4) with a
    WDL head (margin value, then win/draw/loss logits), for every position."""
    net.eval()
    logits, values = [], []
    for i in range(0, len(data), batch):
        obs = encode_obs(net_planes(net), data.cells[i:i + batch], data.p1_to_move[i:i + batch])
        p, v = net(torch.from_numpy(obs).to(device))
        logits.append(p.float().cpu().numpy())
        values.append(v.float().cpu().numpy())
    return np.concatenate(logits), np.concatenate(values)


def _summarize(mask: np.ndarray, g: dict[str, np.ndarray], value_err: np.ndarray,
               sign_ok: np.ndarray, sign_mask: np.ndarray, wdl_ok: np.ndarray | None) -> dict:
    n = int(mask.sum())
    if n == 0:
        return {"n": 0}
    sm = mask & sign_mask
    extra = {} if wdl_ok is None else {"wdl_result_pct": 100 * float(wdl_ok[mask].mean())}
    return {
        "n": n,
        "optimal_pct": 100 * float(g["optimal"][mask].mean()),
        "flip_pct": 100 * float(g["flip"][mask].mean()),
        "regret": float(g["regret"][mask].mean()),
        "value_mae": float(value_err[mask].mean()),
        "value_sign_pct": 100 * float(sign_ok[sm].mean()) if sm.any() else None,
        **extra,
    }


def raw_metrics(net: AZNet, data: LabeledSet, device: str = "cpu",
                value_transform: str = "clip", value_scale: float = VALUE_SCALE) -> dict:
    """Raw-policy (argmax over legal moves, no search) and value-head metrics,
    overall and by ply. value_mae is in net value space; value_sign_pct is how
    often the value head gets the winner right on non-drawn positions, and
    wdl_result_pct (WDL nets) how often the WDL head's likeliest result is right."""
    logits, heads = net_outputs(net, data, device)
    values = heads[:, 0]
    legal = ~np.isnan(data.move_score)
    moves = np.where(legal, logits, -np.inf).argmax(axis=1)
    g = grade_moves(data, moves)

    target = margin_to_value(data.persp * data.score, value_transform, value_scale)
    value_err = np.abs(values - target)
    sign_mask = data.score != 0
    sign_ok = np.sign(values) == np.sign(data.persp * data.score)
    wdl_ok = None
    if heads.shape[1] == 4:  # classes win/draw/loss = 0/1/2, mover's view
        wdl_ok = heads[:, 1:].argmax(axis=1) == 1 - np.sign(data.persp * data.score)

    out = {"all": _summarize(np.ones(len(data), bool), g, value_err, sign_ok, sign_mask, wdl_ok),
           "by_ply": {}}
    for p in np.unique(data.ply):
        out["by_ply"][int(p)] = _summarize(data.ply == p, g, value_err, sign_ok, sign_mask, wdl_ok)
    return out


def random_baseline(data: LabeledSet) -> dict:
    """Expected grades of a uniformly random legal move (analytic)."""
    persp = data.persp[:, None]
    legal = ~np.isnan(data.move_score)
    chosen = np.where(legal, persp * data.move_score, 0.0)
    opt = (persp[:, 0] * data.score)[:, None]
    regret = np.where(legal, np.maximum(opt - chosen, 0.0), 0.0)
    nleg = legal.sum(axis=1)
    per = {
        "regret": regret.sum(axis=1) / nleg,
        "optimal": ((regret == 0) & legal).sum(axis=1) / nleg,
        "flip": ((np.sign(chosen) < np.sign(opt)) & legal).sum(axis=1) / nleg,
    }

    def summ(mask):
        return {"n": int(mask.sum()),
                "optimal_pct": 100 * float(per["optimal"][mask].mean()),
                "flip_pct": 100 * float(per["flip"][mask].mean()),
                "regret": float(per["regret"][mask].mean())}

    out = {"all": summ(np.ones(len(data), bool)), "by_ply": {}}
    for p in np.unique(data.ply):
        out["by_ply"][int(p)] = summ(data.ply == p)
    return out
