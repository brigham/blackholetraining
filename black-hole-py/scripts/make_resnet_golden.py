"""Write a tiny randomized AZResNet and its PyTorch outputs as Go test fixtures.

black-hole-go/pkg/blackhole/aznet_test.go (TestAZResNetGolden) checks the Go
residual forward pass against these. All weights are randomized -- including
each block's c2, which is zero at init -- so the skip path is exercised,
the value head is 4 channels wide to exercise the multi-channel flatten, and
the WDL head is on. A second tiny plain net takes the v1 (mover-relative)
encoding, checking Go's EncodeObsV1 against encode_obs_v1.

Usage: uv run python scripts/make_resnet_golden.py
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import torch

from black_hole.az_net import OBS_PLANES_V1, OBS_PLANES_V2, AZNet, AZResNet, encode_obs, net_planes, save_bhn

ROOT = Path(__file__).resolve().parent.parent
TESTDATA = ROOT.parent / "black-hole-go" / "pkg" / "blackhole" / "testdata"


def random_position(rng: np.random.Generator, ply: int) -> np.ndarray:
    cells = np.zeros(21, dtype=np.int8)
    order = rng.permutation(21)[:ply]
    for i, c in enumerate(order):
        v = i // 2 + 1
        cells[c] = v if i % 2 == 0 else -v
    return cells


def dump(net, cells: np.ndarray, turn: np.ndarray, name: str) -> None:
    with torch.no_grad():
        for p in net.parameters():
            p.copy_(torch.randn_like(p) * 0.2)
    net.eval()
    with torch.no_grad():
        logits, v = net(torch.from_numpy(encode_obs(net_planes(net), cells, turn)))
    out = []
    for i in range(len(cells)):
        pos = {"cells": cells[i].tolist(), "p1_to_move": int(turn[i]),
               "policy": [round(float(x), 6) for x in logits[i]],
               "value": round(float(v[i, 0]), 6)}
        if v.shape[1] == 4:
            pos["wdl"] = [round(float(x), 6) for x in torch.softmax(v[i, 1:], 0)]
        out.append(pos)
    save_bhn(net, TESTDATA / f"{name}.bhn")
    (TESTDATA / f"{name}.json").write_text(json.dumps(out, indent=2) + "\n")
    print(f"wrote {len(out)} positions to {TESTDATA / name}.*")


def main() -> None:
    torch.manual_seed(0)
    rng = np.random.default_rng(0)
    net = AZResNet(ch=16, blocks=2, value_hidden=12, value_ch=4, wdl=True)
    cells = np.stack([random_position(rng, ply) for ply in (0, 3, 8, 13, 19)])
    turn = np.array([1 if (c != 0).sum() % 2 == 0 else 0 for c in cells], dtype=np.int8)
    dump(net, cells, turn, "aznet_res_golden")
    dump(AZNet(planes=OBS_PLANES_V1, ch=16, value_hidden=12), cells, turn, "aznet_v1_golden")
    dump(AZNet(planes=OBS_PLANES_V2, ch=16, value_hidden=12), cells, turn, "aznet_v2_golden")


if __name__ == "__main__":
    main()
