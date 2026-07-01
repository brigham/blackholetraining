"""Fine-tune the policy/value net on self-play data (AlphaZero iteration step).

Reads the JSONL produced by black-hole-go/cmd/selfplay, where each record is a
net-consulted position with:
  * visits  -- MCTS root visit counts => the improved policy target pi, and
  * z        -- the game's final P1 margin => a near-exact value target (the
                endgame tail was solved exactly during self-play).

The net is WARM-STARTED from the current weights (self-play refines the net it
just played with, it does not restart from scratch) and re-exported to the same
.bhn / ONNX / golden artifacts the Go engine consumes.

Pass several --data files to train on a replay window over recent iterations
(more stable than training on the latest iteration alone).

Usage:
  uv run python scripts/train_selfplay.py --data sp_iter1.jsonl [--data sp_iter0.jsonl] \
      [--init <bhn>] [--epochs 6] [--lr 5e-4]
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
    AZNet, CELLS, VALUE_SCALE, encode_obs_v0, load_bhn, save_bhn,
)

ROOT = Path(__file__).resolve().parent.parent
GO_PKG = ROOT.parents[0] / "black-hole-go" / "pkg" / "blackhole"
BHN = GO_PKG / "weights" / "aznet.bhn"
GOLDEN_OUT = GO_PKG / "testdata" / "aznet_golden.json"
ONNX_OUT = ROOT / "export" / "aznet.onnx"


def load_data(paths: list[str]) -> dict:
    cells_l, turn_l, policy_l, value_l, mask_l = [], [], [], [], []
    for p in paths:
        n = 0
        with open(p) as f:
            for line in f:
                e = json.loads(line)
                cells = np.asarray(e["cells"], dtype=np.int8)
                p1 = 1 if e["next_move"] > 0 else 0
                persp = 1.0 if p1 else -1.0
                moves = np.asarray(e["moves"], dtype=np.int64)
                visits = np.asarray(e["visits"], dtype=np.float64)
                tot = visits.sum()
                if tot <= 0:
                    continue
                target = np.zeros(CELLS, dtype=np.float32)
                mask = np.zeros(CELLS, dtype=bool)
                target[moves] = (visits / tot).astype(np.float32)  # pi ~ visits
                mask[moves] = True
                cells_l.append(cells)
                turn_l.append(p1)
                policy_l.append(target)
                value_l.append(np.clip(persp * e["z"] / VALUE_SCALE, -1.0, 1.0))
                mask_l.append(mask)
                n += 1
        print(f"  {p}: {n} positions")
    return {
        "cells": np.stack(cells_l).astype(np.int8),
        "turn": np.asarray(turn_l, dtype=np.int8),
        "policy": np.stack(policy_l).astype(np.float32),
        "value": np.asarray(value_l, dtype=np.float32),
        "mask": np.stack(mask_l),
    }


def train(data: dict, init: str | None, epochs: int, batch: int, lr: float, device: str) -> AZNet:
    net = AZNet().to(device)
    if init:
        load_bhn(net, init)
        print(f"warm-started from {init}")
    opt = torch.optim.Adam(net.parameters(), lr=lr)
    cells = data["cells"].astype(np.int32)
    turn = data["turn"].astype(np.int32)
    policy = torch.from_numpy(data["policy"]).to(device)
    value = torch.from_numpy(data["value"]).to(device).unsqueeze(1)
    mask = torch.from_numpy(data["mask"]).to(device)
    n = cells.shape[0]

    for epoch in range(epochs):
        perm = np.random.permutation(n)
        tot_p = tot_v = 0.0
        t0 = time.time()
        for i in range(0, n, batch):
            idx = perm[i:i + batch]
            obs = torch.from_numpy(encode_obs_v0(cells[idx], turn[idx])).to(device)
            logits, v = net(obs)
            logits = logits.masked_fill(~mask[idx], -1e9)
            logp = F.log_softmax(logits, dim=1)
            ploss = -(policy[idx] * logp).sum(1).mean()
            vloss = F.mse_loss(v, value[idx])
            loss = ploss + vloss
            opt.zero_grad()
            loss.backward()
            opt.step()
            tot_p += ploss.item() * len(idx)
            tot_v += vloss.item() * len(idx)
        print(f"epoch {epoch+1}/{epochs}  policy_ce={tot_p/n:.4f}  value_mse={tot_v/n:.4f}  ({time.time()-t0:.1f}s)")
    return net


def dump_golden(net: AZNet, data: dict, device: str) -> None:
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
    out = [{
        "cells": data["cells"][i].tolist(),
        "p1_to_move": int(data["turn"][i]),
        "policy": [round(float(x), 6) for x in logits[j].cpu().numpy()],
        "value": round(float(v[j, 0].cpu()), 6),
    } for j, i in enumerate(picks)]
    GOLDEN_OUT.write_text(json.dumps(out, indent=2))
    print(f"Wrote {len(out)} golden positions -> {GOLDEN_OUT}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", action="append", required=True, help="self-play JSONL (repeatable)")
    ap.add_argument("--init", default=str(BHN), help="warm-start .bhn (default: current weights)")
    ap.add_argument("--out", default=str(BHN), help="output .bhn (default: overwrite current)")
    ap.add_argument("--epochs", type=int, default=6)
    ap.add_argument("--batch", type=int, default=512)
    ap.add_argument("--lr", type=float, default=5e-4)
    args = ap.parse_args()
    device = "cuda" if torch.cuda.is_available() else "cpu"
    print(f"device={device}")

    print("Loading self-play data ...")
    data = load_data(args.data)
    print(f"Total {data['cells'].shape[0]} positions")
    frac_p1 = (data["value"] > 0).mean()
    print(f"  value target: mean={data['value'].mean():+.3f}  frac>0={frac_p1*100:.0f}%")

    net = train(data, args.init, args.epochs, args.batch, args.lr, device)
    net.eval()

    save_bhn(net, args.out)
    print(f"Wrote weights -> {args.out}")
    dummy = torch.from_numpy(encode_obs_v0(data["cells"][:1].astype(np.int32),
                                           data["turn"][:1].astype(np.int32))).to(device)
    ONNX_OUT.parent.mkdir(exist_ok=True)
    torch.onnx.export(net, dummy, str(ONNX_OUT), opset_version=17,
                      input_names=["input"], output_names=["policy", "value"],
                      dynamic_axes={"input": {0: "b"}, "policy": {0: "b"}, "value": {0: "b"}})
    print(f"Wrote ONNX -> {ONNX_OUT}")
    if args.out == str(BHN):
        dump_golden(net, data, device)


if __name__ == "__main__":
    main()
