"""Compare EncodeObsV2 vs V0 on endgame K=1 performance and across plies.

This script runs a rigorous controlled comparison:
1. Generates self-play games using the champion net (with exact minimax labels
   for endgame plies <= 6).
2. Trains two identical architectures (plain-v8):
   - Model V0: 23 input planes (raw one-hot)
   - Model V2: 28 input planes (EncodeObsV2: safe piece collapsing + signed open piece
     values + banked score)
3. Evaluates both models with Go's eval_solved at K=1 on:
   - Endgame plies (16, 17, 18)
   - Opening/midgame plies (6, 8, 10, 12, 14)
4. Prints before vs after comparative metrics.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import subprocess
import time

import numpy as np
import torch
import torch.nn.functional as F

from black_hole.az_net import (
    CELLS, augment_batch, encode_obs, make_net, save_bhn,
)
from scripts.alphahole import parse_selfplay

ROOT = Path(__file__).resolve().parent.parent
GO_DIR = ROOT.parent / "black-hole-go"
CHAMPION_BHN = GO_DIR / "pkg" / "blackhole" / "weights" / "alphahole.bhn"


def train_model(arch: str, data: dict, epochs: int = 15, batch_size: int = 512,
                lr: float = 2e-3, wd: float = 1e-4, vscale: float = 2.0,
                seed: int = 42, device: str = "auto") -> torch.nn.Module:
    if device == "auto":
        device = "mps" if torch.backends.mps.is_available() else ("cuda" if torch.cuda.is_available() else "cpu")

    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)

    net = make_net(arch).to(device)
    planes = net.conv1.in_channels
    opt = torch.optim.AdamW(net.parameters(), lr=lr, weight_decay=wd)

    n = len(data["z"])
    persp = np.where(data["p1"] == 1, 1.0, -1.0).astype(np.float32)
    vt = np.tanh(persp * data["z"].astype(np.float32) / vscale).astype(np.float32)

    steps_per_epoch = max(1, n // batch_size)
    total_steps = epochs * steps_per_epoch
    print(f"Training {arch} ({planes} planes) for {total_steps} steps on {n} positions (device={device}) ...")

    t0 = time.time()
    net.train()
    for step in range(total_steps):
        idx = rng.integers(0, n, size=batch_size)
        cells, pi, legal = augment_batch(data["cells"][idx], data["pi"][idx], data["legal"][idx], rng)
        obs = torch.from_numpy(encode_obs(planes, cells, data["p1"][idx])).to(device)
        pi_t = torch.from_numpy(np.ascontiguousarray(pi)).to(device)
        legal_t = torch.from_numpy(np.ascontiguousarray(legal)).to(device)
        full_t = torch.from_numpy(data["full"][idx]).to(device)
        vt_t = torch.from_numpy(vt[idx]).to(device)

        logits, v = net(obs)
        logp = F.log_softmax(logits.masked_fill(~legal_t, -1e9), dim=1)
        ce = -(pi_t * logp).sum(1)
        nfull = full_t.sum()
        ploss = (ce * full_t).sum() / nfull.clamp(min=1)
        vloss = (v[:, 0] - vt_t).square().mean()
        loss = ploss + vloss

        opt.zero_grad(set_to_none=True)
        loss.backward()
        opt.step()

        if (step + 1) % (steps_per_epoch * 5) == 0 or step == total_steps - 1:
            print(f"  step {step + 1}/{total_steps}: loss={loss.item():.4f} (policy_ce={ploss.item():.4f}, value_mse={vloss.item():.4f})")

    print(f"Training done in {time.time() - t0:.1f}s")
    net.eval()
    net.cpu()
    return net


def run_eval(weights_path: Path, plies: str, per_ply: int, k: int = 1, sims: int = 200, seed: int = 7) -> str:
    cmd = [
        "go", "run", "cmd/eval_solved/main.go",
        "-weights", str(weights_path),
        "-k", str(k),
        "-sims", str(sims),
        "-plies", plies,
        "-perply", str(per_ply),
        "-seed", str(seed),
    ]
    proc = subprocess.run(cmd, cwd=GO_DIR, capture_output=True, text=True, check=True)
    return proc.stdout.strip()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--games", type=int, default=2000, help="self-play games to generate")
    parser.add_argument("--epochs", type=int, default=15, help="training epochs")
    parser.add_argument("--sims", type=int, default=100, help="self-play sims")
    args = parser.parse_args()

    jsonl_path = ROOT / "export" / f"compare_selfplay_{args.games}.jsonl"
    jsonl_path.parent.mkdir(parents=True, exist_ok=True)

    if not jsonl_path.exists():
        print(f"Generating {args.games} games via Go cmd/selfplay ...")
        t0 = time.time()
        cmd = [
            "go", "run", "cmd/selfplay/main.go",
            "-weights", str(CHAMPION_BHN),
            "-exactempties", "6",
            "-games", str(args.games),
            "-sims", str(args.sims),
            "-k", "1",
            "-out", str(jsonl_path),
        ]
        subprocess.run(cmd, cwd=GO_DIR, check=True)
        print(f"Self-play generated in {time.time() - t0:.1f}s")

    print(f"Parsing self-play records from {jsonl_path} ...")
    data = parse_selfplay(jsonl_path)
    print(f"Total positions: {len(data['z'])} (exact-labeled: {data['exact'].sum()})")

    # Train Model V0 (plain-v8, 23 planes)
    print("\n--- Training Model V0 (v0 encoding, 23 planes) ---")
    model_v0 = train_model("plain-v8", data, epochs=args.epochs, seed=42)
    v0_bhn = ROOT / "export" / "model_v0.bhn"
    save_bhn(model_v0, v0_bhn)

    # Train Model V2 (plain-v8-o2, 28 planes, EncodeObsV2)
    print("\n--- Training Model V2 (EncodeObsV2, 28 planes) ---")
    model_v2 = train_model("plain-v8-o2", data, epochs=args.epochs, seed=42)
    v2_bhn = ROOT / "export" / "model_v2.bhn"
    save_bhn(model_v2, v2_bhn)

    print("\n" + "="*70)
    print("EVALUATION: Endgame Plies 16, 17, 18 at K=1 (sims=200, perply=100)")
    print("="*70)

    print("\n[Baseline: Shipped Champion alphahole.bhn (x3)]")
    print(run_eval(CHAMPION_BHN, "16,17,18", 100))

    print("\n[Model V0 (same training data, 23-plane baseline)]")
    print(run_eval(v0_bhn, "16,17,18", 100))

    print("\n[Model V2 (same training data, EncodeObsV2 28-plane)]")
    print(run_eval(v2_bhn, "16,17,18", 100))

    print("\n" + "="*70)
    print("EVALUATION: Plies 6, 8, 10, 12, 14 at K=1 (sims=200, perply=30)")
    print("="*70)

    print("\n[Baseline: Shipped Champion alphahole.bhn (x3)]")
    print(run_eval(CHAMPION_BHN, "6,8,10,12,14", 30))

    print("\n[Model V0 (same training data, 23-plane baseline)]")
    print(run_eval(v0_bhn, "6,8,10,12,14", 30))

    print("\n[Model V2 (same training data, EncodeObsV2 28-plane)]")
    print(run_eval(v2_bhn, "6,8,10,12,14", 30))


if __name__ == "__main__":
    main()
