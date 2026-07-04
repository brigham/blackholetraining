"""Train the MCTS policy+value net (AlphaZero-lite) on the exact opening book.

The book stores, for every covered position, the perfect-play score of *every*
legal move. That is a ready-made supervised signal:

  * policy target = softmax over mover-perspective move scores (concentrates on
    optimal moves, keeps some mass on near-optimal ones), and
  * value target  = the position's exact margin, normalized to the tanh range.

No self-play is needed for this first stage. Outputs:
  * <go>/pkg/blackhole/weights/aznet.bhn   embedded weights for the Go forward pass
  * export/aznet.onnx                       for validation / server parity
  * <go>/pkg/blackhole/testdata/aznet_golden.json  golden outputs for the Go test

Usage:
  uv run python scripts/train_az_net.py [--epochs N] [--limit N] [--rebuild]
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from black_hole.az_net import (
    AZNet, CELLS, VALUE_SCALE, augment_batch, encode_obs_v0, save_bhn,
)

ROOT = Path(__file__).resolve().parent.parent
BOOK = ROOT.parents[0] / "opening-book" / "book_v3.jsonl"
CACHE = ROOT / "export" / "az_dataset.npz"
GO_PKG = ROOT.parents[0] / "black-hole-go" / "pkg" / "blackhole"
BHN_OUT = GO_PKG / "weights" / "aznet.bhn"
GOLDEN_OUT = GO_PKG / "testdata" / "aznet_golden.json"
ONNX_OUT = ROOT / "export" / "aznet.onnx"

POLICY_TEMP = 1.0


def parse_record(e: dict) -> tuple[np.ndarray, int, np.ndarray, np.ndarray, float]:
    """Parse one book-format JSONL record into (cells, p1_to_move, policy, mask, value)."""
    cells = np.asarray(e["cells"], dtype=np.int8)
    p1 = 1 if e["next_move"] > 0 else 0
    persp = 1.0 if p1 else -1.0

    target = np.zeros(CELLS, dtype=np.float32)
    mask = np.zeros(CELLS, dtype=bool)
    mv_idx = np.array([m["move"] for m in e["moves"]], dtype=np.int64)
    mv_score = np.array([m["score"] for m in e["moves"]], dtype=np.float32)
    mover = persp * mv_score
    w = np.exp((mover - mover.max()) / POLICY_TEMP)
    w /= w.sum()
    target[mv_idx] = w
    mask[mv_idx] = True
    value = np.clip(persp * e["score"] / VALUE_SCALE, -1.0, 1.0)
    return cells, p1, target, mask, value


def build_dataset(limit: int | None, rebuild: bool) -> dict:
    if CACHE.exists() and not rebuild and limit is None:
        d = np.load(CACHE)
        print(f"Loaded cached dataset: {d['cells'].shape[0]} positions")
        return {k: d[k] for k in d.files}

    print(f"Streaming {BOOK} ...")
    cells_list, turn_list, policy_list, value_list, mask_list = [], [], [], [], []
    t0 = time.time()
    with open(BOOK) as f:
        for n, line in enumerate(f):
            if limit is not None and n >= limit:
                break
            e = json.loads(line)
            cells, p1, target, mask, value = parse_record(e)

            cells_list.append(cells)
            turn_list.append(p1)
            policy_list.append(target)
            value_list.append(value)
            mask_list.append(mask)
            if (n + 1) % 100000 == 0:
                print(f"  {n + 1} positions ({time.time() - t0:.1f}s)")

    data = {
        "cells": np.stack(cells_list).astype(np.int8),
        "turn": np.asarray(turn_list, dtype=np.int8),
        "policy": np.stack(policy_list).astype(np.float32),
        "value": np.asarray(value_list, dtype=np.float32),
        "mask": np.stack(mask_list),
    }
    print(f"Built {data['cells'].shape[0]} positions in {time.time() - t0:.1f}s")
    raw = data["value"] * VALUE_SCALE
    clipped = np.mean(np.abs(raw) > VALUE_SCALE)
    print(f"  margin |score|: max={np.abs(raw).max():.0f} p99={np.percentile(np.abs(raw),99):.0f} "
          f"clipped@scale={clipped*100:.2f}%")
    if limit is None:
        CACHE.parent.mkdir(exist_ok=True)
        np.savez(CACHE, **data)
    return data


def load_extra_file(path: Path) -> dict:
    """Parse one extra book-format JSONL file (same record shape as the book)."""
    cells_list, turn_list, policy_list, value_list, mask_list = [], [], [], [], []
    with open(path) as f:
        for line in f:
            e = json.loads(line)
            cells, p1, target, mask, value = parse_record(e)
            cells_list.append(cells)
            turn_list.append(p1)
            policy_list.append(target)
            value_list.append(value)
            mask_list.append(mask)
    data = {
        "cells": np.stack(cells_list).astype(np.int8) if cells_list else np.zeros((0, CELLS), dtype=np.int8),
        "turn": np.asarray(turn_list, dtype=np.int8),
        "policy": np.stack(policy_list).astype(np.float32) if policy_list else np.zeros((0, CELLS), dtype=np.float32),
        "value": np.asarray(value_list, dtype=np.float32),
        "mask": np.stack(mask_list) if mask_list else np.zeros((0, CELLS), dtype=bool),
    }
    print(f"  {path}: {data['cells'].shape[0]} extra positions")
    return data


def load_extra(paths: list[str] | None, repeat: int) -> dict | None:
    """Parse and concatenate --extra JSONL files; never touches the npz cache."""
    if not paths:
        return None
    parts = [load_extra_file(Path(p)) for p in paths]
    data = {k: np.concatenate([d[k] for d in parts], axis=0) for k in parts[0]}
    if repeat > 1:
        data = {k: np.tile(v, (repeat,) + (1,) * (v.ndim - 1)) for k, v in data.items()}
    return data


def train(data: dict, epochs: int, batch: int, lr: float, device: str, augment: bool = True) -> AZNet:
    net = AZNet().to(device)
    opt = torch.optim.Adam(net.parameters(), lr=lr)
    cells = data["cells"].astype(np.int32)
    turn = data["turn"].astype(np.int32)
    policy_np = data["policy"]
    mask_np = data["mask"]
    value = torch.from_numpy(data["value"]).to(device).unsqueeze(1)
    n = cells.shape[0]
    rng = np.random.default_rng(0)

    for epoch in range(epochs):
        perm = np.random.permutation(n)
        t0 = time.time()
        tot_p = tot_v = 0.0
        for i in range(0, n, batch):
            idx = perm[i:i + batch]
            c, pol, msk = cells[idx], policy_np[idx], mask_np[idx]
            if augment:
                # Random board symmetry per sample (value/turn are invariant).
                c, pol, msk = augment_batch(c, pol, msk, rng)
            obs = torch.from_numpy(encode_obs_v0(c, turn[idx])).to(device)
            mask_t = torch.from_numpy(np.ascontiguousarray(msk)).to(device)
            pol_t = torch.from_numpy(np.ascontiguousarray(pol)).to(device)
            logits, v = net(obs)
            logits = logits.masked_fill(~mask_t, -1e9)
            logp = F.log_softmax(logits, dim=1)
            ploss = -(pol_t * logp).sum(1).mean()
            vloss = F.mse_loss(v, value[idx])
            loss = ploss + vloss
            opt.zero_grad()
            loss.backward()
            opt.step()
            tot_p += ploss.item() * len(idx)
            tot_v += vloss.item() * len(idx)
        print(f"epoch {epoch+1}/{epochs}  policy_ce={tot_p/n:.4f}  value_mse={tot_v/n:.4f}  "
              f"({time.time()-t0:.1f}s)")
    return net


def dump_golden(net: AZNet, data: dict, device: str, golden_out: Path = GOLDEN_OUT) -> None:
    # One position per distinct ply present, for spread coverage.
    seen, picks = set(), []
    filled = (data["cells"] != 0).sum(1)
    for i in range(data["cells"].shape[0]):
        p = int(filled[i])
        if p not in seen:
            seen.add(p)
            picks.append(i)
        if len(picks) >= 12:
            break
    cells = data["cells"][picks].astype(np.int32)
    turn = data["turn"][picks].astype(np.int32)
    obs = torch.from_numpy(encode_obs_v0(cells, turn)).to(device)
    with torch.no_grad():
        logits, v = net(obs)
    out = []
    for j, i in enumerate(picks):
        out.append({
            "cells": data["cells"][i].tolist(),
            "p1_to_move": int(data["turn"][i]),
            "policy": [round(float(x), 6) for x in logits[j].cpu().numpy()],
            "value": round(float(v[j, 0].cpu()), 6),
        })
    golden_out.parent.mkdir(parents=True, exist_ok=True)
    golden_out.write_text(json.dumps(out, indent=2))
    print(f"Wrote {len(out)} golden positions -> {golden_out}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=int, default=8)
    ap.add_argument("--batch", type=int, default=1024)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--limit", type=int, default=None, help="cap positions (smoke test)")
    ap.add_argument("--rebuild", action="store_true")
    # Off by default: it did not help here (see AZNet docstring). Kept as an
    # option because it's a valid game invariance (proven in symcheck_test.go).
    ap.add_argument("--augment", dest="augment", action="store_true", help="enable 6-fold symmetry augmentation")
    ap.add_argument("--extra", action="append", default=None, metavar="PATH",
                     help="extra book-format JSONL file to append to the dataset (repeatable); "
                          "never cached, parsed fresh every run")
    ap.add_argument("--extra-repeat", type=int, default=1,
                     help="duplicate the --extra positions N times (oversampling)")
    ap.add_argument("--bhn-out", type=Path, default=BHN_OUT)
    ap.add_argument("--onnx-out", type=Path, default=ONNX_OUT)
    ap.add_argument("--skip-golden", action="store_true", help="skip writing the golden test file")
    args = ap.parse_args()
    device = "cuda" if torch.cuda.is_available() else "cpu"
    print(f"device={device}")

    data = build_dataset(args.limit, args.rebuild)
    n_book = data["cells"].shape[0]
    extra = load_extra(args.extra, args.extra_repeat)
    n_extra = extra["cells"].shape[0] if extra is not None else 0
    if extra is not None:
        data = {k: np.concatenate([data[k], extra[k]], axis=0) for k in data}
    print(f"dataset: {data['cells'].shape[0]} positions total "
          f"({n_book} book + {n_extra} extra)")

    print(f"augment={args.augment}")
    net = train(data, args.epochs, args.batch, args.lr, device, args.augment)
    net.eval()

    args.bhn_out.parent.mkdir(parents=True, exist_ok=True)
    save_bhn(net, args.bhn_out)
    print(f"Wrote weights -> {args.bhn_out}")

    dummy = torch.from_numpy(encode_obs_v0(data["cells"][:1].astype(np.int32),
                                           data["turn"][:1].astype(np.int32))).to(device)
    args.onnx_out.parent.mkdir(exist_ok=True)
    torch.onnx.export(
        net, dummy, str(args.onnx_out), opset_version=17,
        input_names=["input"], output_names=["policy", "value"],
        dynamic_axes={"input": {0: "b"}, "policy": {0: "b"}, "value": {0: "b"}},
    )
    print(f"Wrote ONNX -> {args.onnx_out}")

    if not args.skip_golden:
        dump_golden(net, data, device)


if __name__ == "__main__":
    main()
