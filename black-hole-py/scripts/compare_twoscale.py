"""Controlled experiment comparing Single-Scale Tanh vs Two-Scale Tanh."""

from pathlib import Path
import subprocess
import time

import numpy as np
import torch
import torch.nn.functional as F

from black_hole.az_net import (
    augment_batch, encode_obs, make_net, save_bhn, net_planes,
)
from scripts.alphahole import load_window

ROOT = Path(__file__).resolve().parent.parent
GO_DIR = ROOT.parent / "black-hole-go"
RUN_DIR = ROOT / "runs" / "alphahole" / "o2"
BOOK_PATH = ROOT.parent / "opening-book" / "book_v3.jsonl"


def train_model(name: str, data: dict, two_scale: bool, steps: int = 2000,
                lr: float = 1e-4, vscale: float = 2.0, vscale2: float = 12.0,
                device: str = "mps") -> Path:
    torch.manual_seed(42)
    rng = np.random.default_rng(42)

    # Initialize from gen_045
    ckpt = torch.load(RUN_DIR / "gen_045.pt", map_location=device)
    net = make_net("plain-v8-o2").to(device)
    net.load_state_dict(ckpt["model"])
    planes = net_planes(net)
    opt = torch.optim.AdamW(net.parameters(), lr=lr, weight_decay=1e-4)

    n = len(data["z"])
    persp = np.where(data["p1"] == 1, 1.0, -1.0).astype(np.float32)
    z = (persp * data["z"]).astype(np.float32)

    if two_scale:
        vt = 0.8 * np.tanh(z / vscale) + 0.2 * np.tanh(z / vscale2)
    else:
        vt = np.tanh(z / vscale)
    vt = vt.astype(np.float32)

    print(f"\n--- Training {name} (two_scale={two_scale}, {steps} steps) ---")
    t0 = time.time()
    net.train()
    for step in range(steps):
        idx = rng.integers(0, n, size=512)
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

        if (step + 1) % 500 == 0:
            print(f"  step {step+1}/{steps}: loss={loss.item():.4f} (ce={ploss.item():.4f}, vmse={vloss.item():.4f})")

    print(f"Training completed in {time.time() - t0:.1f}s")
    out_bhn = ROOT / "export" / f"{name}.bhn"
    save_bhn(net, out_bhn)
    return out_bhn


def run_eval_solved(bhn_path: Path, plies: str, per_ply: int, twoscale: bool = False) -> str:
    cmd = [
        str(GO_DIR / "bin" / "eval_solved"),
        "-weights", str(bhn_path),
        "-k", "1",
        "-sims", "200",
        "-plies", plies,
        "-perply", str(per_ply),
        "-seed", "7",
    ]
    if twoscale:
        cmd.append("-twoscale")
    proc = subprocess.run(cmd, cwd=GO_DIR, capture_output=True, text=True, check=True)
    return proc.stdout.strip()


def run_arena(spec_a: str, spec_b: str, openings: int = 50, book: Path | None = None) -> str:
    cmd = [
        str(GO_DIR / "bin" / "arena"),
        "-a", spec_a,
        "-b", spec_b,
        "-openings", str(openings),
        "-oply", "2",
    ]
    if book:
        cmd += ["-book", str(book)]
    proc = subprocess.run(cmd, cwd=GO_DIR, capture_output=True, text=True, check=True)
    return proc.stdout.strip()


def main():
    print("Loading 400,000 replay window...")
    data, _ = load_window(RUN_DIR, upto_gen=44, window=400_000)

    # 1. Train Control (Single Tanh, vscale=2.0)
    bhn_single = train_model("single_scale_ctrl", data, two_scale=False, steps=2000)

    # 2. Train Two-Scale Tanh (0.8*tanh(m/2) + 0.2*tanh(m/12))
    bhn_two = train_model("two_scale_exp", data, two_scale=True, steps=2000)

    print("\n" + "="*70)
    print("EVALUATION: Midgame Plies (6, 8, 10, 12, 14) at K=1 (sims=200)")
    print("="*70)
    print("\n[Control: Single-Scale Tanh]")
    print(run_eval_solved(bhn_single, "6,8,10,12,14", 30, twoscale=False))
    print("\n[Experiment: Two-Scale Tanh]")
    print(run_eval_solved(bhn_two, "6,8,10,12,14", 30, twoscale=True))

    print("\n" + "="*70)
    print("EVALUATION: Endgame Plies (16, 17, 18) at K=1 (sims=200)")
    print("="*70)
    print("\n[Control: Single-Scale Tanh]")
    print(run_eval_solved(bhn_single, "16,17,18", 100, twoscale=False))
    print("\n[Experiment: Two-Scale Tanh]")
    print(run_eval_solved(bhn_two, "16,17,18", 100, twoscale=True))

    print("\n" + "="*70)
    print("HEAD-TO-HEAD MATCH: Two-Scale (A) vs Single-Scale (B) (100 games at K=1)")
    print("="*70)
    spec_two = f"net:w={bhn_two},sims=200,k=1,twoscale=1,vscale=2.0,vscale2=12.0"
    spec_single = f"net:w={bhn_single},sims=200,k=1,tanh=1,vscale=2.0"
    print(run_arena(spec_two, spec_single, openings=50))

    print("\n" + "="*70)
    print("BENCHMARK VS PERFECT PLAY (50 games at App Settings K=12, 2000 sims)")
    print("="*70)
    spec_two_app = f"net:w={bhn_two},sims=2000,k=12,ms=2500,twoscale=1,vscale=2.0,vscale2=12.0"
    spec_single_app = f"net:w={bhn_single},sims=2000,k=12,ms=2500,tanh=1,vscale=2.0"
    print("\n[Single-Scale vs Perfect]")
    print(run_arena(spec_single_app, "perfect", openings=25, book=BOOK_PATH))
    print("\n[Two-Scale vs Perfect]")
    print(run_arena(spec_two_app, "perfect", openings=25, book=BOOK_PATH))


if __name__ == "__main__":
    main()
