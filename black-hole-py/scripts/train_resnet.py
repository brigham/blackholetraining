"""Train and compare ResNet (res4x48-v8-o2) vs Plain (plain-v8-o2) on the o2 replay window."""

import argparse
import json
from pathlib import Path
import subprocess
import time

import numpy as np
import torch
import torch.nn.functional as F

from black_hole.az_net import (
    CELLS, augment_batch, encode_obs, make_net, save_bhn, net_planes,
)
from scripts.alphahole import load_window

ROOT = Path(__file__).resolve().parent.parent
GO_DIR = ROOT.parent / "black-hole-go"
RUN_DIR = ROOT / "runs" / "alphahole" / "o2"


def train_model(arch: str, data: dict, steps: int = 5000, batch_size: int = 512,
                lr: float = 1e-3, wd: float = 1e-4, vscale: float = 2.0,
                seed: int = 42, device: str = "auto") -> torch.nn.Module:
    if device == "auto":
        device = "mps" if torch.backends.mps.is_available() else ("cuda" if torch.cuda.is_available() else "cpu")

    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)

    net = make_net(arch).to(device)
    planes = net_planes(net)
    opt = torch.optim.AdamW(net.parameters(), lr=lr, weight_decay=wd)

    n = len(data["z"])
    persp = np.where(data["p1"] == 1, 1.0, -1.0).astype(np.float32)
    vt = np.tanh(persp * data["z"].astype(np.float32) / vscale).astype(np.float32)

    n_params = sum(p.numel() for p in net.parameters())
    print(f"Training {arch} ({n_params:,} params, {planes} planes) for {steps} steps on {n} positions ({device}) ...")

    t0 = time.time()
    net.train()
    for step in range(steps):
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

        if (step + 1) % 1000 == 0 or step == steps - 1:
            print(f"  step {step + 1}/{steps}: loss={loss.item():.4f} (policy_ce={ploss.item():.4f}, value_mse={vloss.item():.4f})")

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


def run_arena(weights_a: Path, weights_b: Path, openings: int = 50) -> str:
    cmd = [
        "go", "run", "cmd/arena/main.go",
        "-a", f"net:w={weights_a},sims=200,k=1,vscale=2.0",
        "-b", f"net:w={weights_b},sims=200,k=1,vscale=2.0",
        "-openings", str(openings),
        "-oply", "2",
    ]
    proc = subprocess.run(cmd, cwd=GO_DIR, capture_output=True, text=True, check=True)
    return proc.stdout.strip()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--steps", type=int, default=5000)
    parser.add_argument("--lr", type=float, default=1e-3)
    args = parser.parse_args()

    print("Loading 400,000 replay window from o2 run ...")
    data, _ = load_window(RUN_DIR, upto_gen=44, window=400_000)
    print(f"Loaded {len(data['z'])} positions.")

    # Train ResNet
    resnet_bhn = ROOT / "export" / "resnet_4x48.bhn"
    net_res = train_model("res4x48-v8-o2", data, steps=args.steps, lr=args.lr)
    save_bhn(net_res, resnet_bhn)

    print("\n" + "="*70)
    print("EVALUATION: Midgame Plies 6, 8, 10, 12, 14 at K=1 (sims=200, perply=30)")
    print("="*70)
    gen45_bhn = RUN_DIR / "gen_045.bhn"
    print("\n[Control: Gen 45 plain-v8-o2]")
    print(run_eval(gen45_bhn, "6,8,10,12,14", 30))

    print("\n[Experiment: ResNet res4x48-v8-o2]")
    print(run_eval(resnet_bhn, "6,8,10,12,14", 30))

    print("\n" + "="*70)
    print("EVALUATION: Endgame Plies 16, 17, 18 at K=1 (sims=200, perply=100)")
    print("="*70)
    print("\n[Control: Gen 45 plain-v8-o2]")
    print(run_eval(gen45_bhn, "16,17,18", 100))

    print("\n[Experiment: ResNet res4x48-v8-o2]")
    print(run_eval(resnet_bhn, "16,17,18", 100))

    print("\n" + "="*70)
    print("HEAD-TO-HEAD ARENA: ResNet (A) vs Gen 45 (B)")
    print("="*70)
    print(run_arena(resnet_bhn, gen45_bhn, openings=50))


if __name__ == "__main__":
    main()
