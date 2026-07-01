"""Restore the original (narrow, un-augmented) supervised net as the shipped
weights, regenerating a matching golden file so the Go parity test stays valid.

The augment+widen experiment measured worse than the original, so we ship the
original. It was trained with the pre-experiment architecture (ch=48, value
head 48); we load that shape explicitly.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import torch

from black_hole.az_net import AZNet, encode_obs_v0, load_bhn, save_bhn

ROOT = Path(__file__).resolve().parent.parent
GO_PKG = ROOT.parents[0] / "black-hole-go" / "pkg" / "blackhole"
BACKUP = GO_PKG / "weights" / "aznet_supervised.bhn"
BHN = GO_PKG / "weights" / "aznet.bhn"
GOLDEN = GO_PKG / "testdata" / "aznet_golden.json"
CACHE = ROOT / "export" / "az_dataset.npz"

net = AZNet(ch=48, value_hidden=48)  # original architecture
load_bhn(net, BACKUP)
net.eval()
save_bhn(net, BHN)
print(f"restored {BACKUP.name} -> {BHN}")

d = np.load(CACHE)
cells_all, turn_all = d["cells"], d["turn"]
seen, picks = set(), []
filled = (cells_all != 0).sum(1)
for i in range(cells_all.shape[0]):
    p = int(filled[i])
    if p not in seen:
        seen.add(p)
        picks.append(i)
    if len(picks) >= 12:
        break
cells = cells_all[picks].astype(np.int32)
turn = turn_all[picks].astype(np.int32)
with torch.no_grad():
    logits, v = net(torch.from_numpy(encode_obs_v0(cells, turn)))
out = [{
    "cells": cells_all[i].tolist(),
    "p1_to_move": int(turn_all[i]),
    "policy": [round(float(x), 6) for x in logits[j].numpy()],
    "value": round(float(v[j, 0]), 6),
} for j, i in enumerate(picks)]
GOLDEN.write_text(json.dumps(out, indent=2))
print(f"wrote {len(out)} golden positions -> {GOLDEN}")
