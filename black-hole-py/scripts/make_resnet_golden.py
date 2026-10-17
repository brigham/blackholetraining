"""Write a tiny randomized AZResNet and its PyTorch outputs as Go test fixtures.

black-hole-go/pkg/blackhole/aznet_test.go (TestAZResNetGolden) checks the Go
residual forward pass against these. All weights are randomized -- including
each block's c2, which is zero at init -- so the skip path is exercised,
the value head is 4 channels wide to exercise the multi-channel flatten, and
the WDL head is on.

Usage: uv run python scripts/make_resnet_golden.py
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import torch

from black_hole.az_net import AZResNet, encode_obs_v0, save_bhn

ROOT = Path(__file__).resolve().parent.parent
TESTDATA = ROOT.parent / "black-hole-go" / "pkg" / "blackhole" / "testdata"


def random_position(rng: np.random.Generator, ply: int) -> np.ndarray:
    cells = np.zeros(21, dtype=np.int8)
    order = rng.permutation(21)[:ply]
    for i, c in enumerate(order):
        v = i // 2 + 1
        cells[c] = v if i % 2 == 0 else -v
    return cells


def main() -> None:
    torch.manual_seed(0)
    rng = np.random.default_rng(0)
    net = AZResNet(ch=16, blocks=2, value_hidden=12, value_ch=4, wdl=True)
    with torch.no_grad():
        for p in net.parameters():
            p.copy_(torch.randn_like(p) * 0.2)
    net.eval()

    cells = np.stack([random_position(rng, ply) for ply in (0, 3, 8, 13, 19)])
    turn = np.array([1 if (c != 0).sum() % 2 == 0 else 0 for c in cells], dtype=np.int8)
    with torch.no_grad():
        logits, v = net(torch.from_numpy(encode_obs_v0(cells, turn)))
    out = [{"cells": cells[i].tolist(), "p1_to_move": int(turn[i]),
            "policy": [round(float(x), 6) for x in logits[i]],
            "value": round(float(v[i, 0]), 6),
            "wdl": [round(float(x), 6) for x in torch.softmax(v[i, 1:], 0)]}
           for i in range(len(cells))]
    save_bhn(net, TESTDATA / "aznet_res_golden.bhn")
    (TESTDATA / "aznet_res_golden.json").write_text(json.dumps(out, indent=2) + "\n")
    print(f"wrote {len(out)} positions to {TESTDATA}")


if __name__ == "__main__":
    main()
