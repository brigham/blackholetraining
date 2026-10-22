"""Test ply-scheduled q-target blending on the o2 replay window."""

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


def train_eval_variant(name: str, data: dict, q_schedule: float, steps: int = 1500,
                       lr: float = 1e-4, vscale: float = 2.0, device: str = "mps"):
    torch.manual_seed(42)
    rng = np.random.default_rng(42)

    # Start from gen_045 weights
    ckpt = torch.load(RUN_DIR / "gen_045.pt", map_location=device)
    net = make_net("plain-v8-o2").to(device)
    net.load_state_dict(ckpt["model"])
    planes = net_planes(net)
    opt = torch.optim.AdamW(net.parameters(), lr=lr, weight_decay=1e-4)

    n = len(data["z"])
    persp = np.where(data["p1"] == 1, 1.0, -1.0).astype(np.float32)
    vt = np.tanh(persp * data["z"].astype(np.float32) / vscale).astype(np.float32)

    if q_schedule > 0:
        plies = data["ply"].astype(np.float32)
        w = np.clip((14.0 - plies) / 6.0, 0.0, 1.0) * q_schedule
        w = np.where(data["exact"], 0.0, w)
        vt = (1.0 - w) * vt + w * data["q"]
    vt = vt.astype(np.float32)

    print(f"\n--- Training {name} (q_schedule={q_schedule}, {steps} steps) ---")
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

    print(f"Done in {time.time()-t0:.1f}s")
    out_bhn = ROOT / "export" / f"{name}.bhn"
    save_bhn(net, out_bhn)

    # Eval midgame
    cmd = [
        "go", "run", "cmd/eval_solved/main.go",
        "-weights", str(out_bhn),
        "-k", "1", "-sims", "200", "-plies", "6,8,10,12,14", "-perply", "30", "-seed", "7",
    ]
    proc = subprocess.run(cmd, cwd=GO_DIR, capture_output=True, text=True, check=True)
    print(proc.stdout.strip())
    return out_bhn


def main():
    print("Loading 400,000 replay window...")
    data, _ = load_window(RUN_DIR, upto_gen=44, window=400_000)

    # Variant A: Baseline control (q_schedule = 0.0)
    bhn_ctrl = train_eval_variant("ctrl_no_q", data, q_schedule=0.0)

    # Variant B: Ply-scheduled q-target (q_schedule = 0.6)
    bhn_q = train_eval_variant("exp_q_sched", data, q_schedule=0.6)

    # Head to head arena
    print("\n" + "="*70)
    print("HEAD TO HEAD: q_schedule=0.6 (A) vs Control (B)")
    print("="*70)
    cmd = [
        "go", "run", "cmd/arena/main.go",
        "-a", f"net:w={bhn_q},sims=200,k=1,vscale=2.0",
        "-b", f"net:w={bhn_ctrl},sims=200,k=1,vscale=2.0",
        "-openings", "50", "-oply", "2",
    ]
    proc = subprocess.run(cmd, cwd=GO_DIR, capture_output=True, text=True, check=True)
    print(proc.stdout.strip())


if __name__ == "__main__":
    main()
