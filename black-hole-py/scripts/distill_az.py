"""Train a fresh AlphaHole-architecture net on existing self-play data.

Used to bootstrap a new architecture (e.g. a residual tower) from an AlphaHole
lineage's replay data before it continues self-play with
`alphahole.py --init`. Targets are exactly the self-play loop's: visit
distributions from full searches (policy) and tanh(mover margin / vscale)
(value; positions marked exact keep their exact value, 'novalue' ones are
masked). No book, gap labels or solver calls -- only what self-play recorded.

Usage:
  uv run python scripts/distill_az.py --arch res4x48-v8-o2 --data o2:26-44 c2:0-23 \
      --steps 30000 --out runs/alphahole/distill/res4x48.bhn
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from black_hole.az_eval import load_labeled, raw_metrics
from black_hole.az_net import augment_batch, encode_obs, make_net, net_planes, save_bhn

ROOT = Path(__file__).resolve().parent.parent
RUNS = ROOT / "runs" / "alphahole"


def load(specs: list[str]) -> dict:
    """Concatenate self-play npz files given as run:first-last generation ranges."""
    parts = []
    for spec in specs:
        run, rng = spec.split(":")
        lo, hi = (int(x) for x in rng.split("-"))
        for g in range(lo, hi + 1):
            d = dict(np.load(RUNS / run / "selfplay" / f"gen_{g:03d}.npz"))
            for k in ("exact", "rand", "novalue"):
                d.setdefault(k, np.zeros(len(d["z"]), dtype=bool))
            parts.append({k: d[k] for k in ("cells", "p1", "pi", "legal", "full", "z", "novalue")})
    return {k: np.concatenate([p[k] for p in parts]) for k in parts[0]}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--arch", required=True)
    ap.add_argument("--data", nargs="+", required=True, help="run:first-last self-play generations")
    ap.add_argument("--steps", type=int, default=30000)
    ap.add_argument("--batch", type=int, default=512)
    ap.add_argument("--lr", type=float, default=1e-3, help="peak lr (cosine decay to 0)")
    ap.add_argument("--wd", type=float, default=1e-4)
    ap.add_argument("--vscale", type=float, default=2.0)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--device", default="mps" if torch.backends.mps.is_available() else "cpu")
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()

    data = load(args.data)
    n = len(data["z"])
    persp = np.where(data["p1"] == 1, 1.0, -1.0).astype(np.float32)
    vt = np.tanh(persp * data["z"].astype(np.float32) / args.vscale).astype(np.float32)
    vmask = ~data["novalue"]

    torch.manual_seed(args.seed)
    rng = np.random.default_rng(args.seed)
    net = make_net(args.arch).to(args.device)
    planes = net_planes(net)
    opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=args.wd)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=args.lr, total_steps=args.steps, pct_start=0.05)
    nparams = sum(p.numel() for p in net.parameters())
    print(f"{args.arch}: {nparams:,} params, {n:,} positions, {args.steps} steps on {args.device}", flush=True)

    t0 = time.time()
    net.train()
    for step in range(args.steps):
        idx = rng.integers(0, n, size=args.batch)
        cells, pi, legal = augment_batch(data["cells"][idx], data["pi"][idx], data["legal"][idx], rng)
        obs = torch.from_numpy(encode_obs(planes, cells, data["p1"][idx])).to(args.device)
        pi_t = torch.from_numpy(np.ascontiguousarray(pi)).to(args.device)
        legal_t = torch.from_numpy(np.ascontiguousarray(legal)).to(args.device)
        full_t = torch.from_numpy(data["full"][idx]).to(args.device)
        vm_t = torch.from_numpy(vmask[idx]).to(args.device)
        logits, v = net(obs)
        logp = F.log_softmax(logits.masked_fill(~legal_t, -1e9), dim=1)
        ploss = (-(pi_t * logp).sum(1) * full_t).sum() / full_t.sum().clamp(min=1)
        vloss = ((v[:, 0] - torch.from_numpy(vt[idx]).to(args.device)).square() * vm_t).sum() / vm_t.sum().clamp(min=1)
        opt.zero_grad(set_to_none=True)
        (ploss + vloss).backward()
        opt.step()
        sched.step()
        if (step + 1) % 2000 == 0:
            print(f"  step {step + 1}: policy ce {ploss.item():.3f}  value mse {vloss.item():.4f}  "
                  f"({time.time() - t0:.0f}s)", flush=True)

    net.eval()
    net.cpu()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    save_bhn(net, args.out)
    m = raw_metrics(net, load_labeled(ROOT / "runs" / "evalset_v1.jsonl"), "cpu",
                    value_transform="tanh", value_scale=args.vscale)
    summary = {"arch": args.arch, "params": nparams, "positions": n, "steps": args.steps,
               "raw_optimal_pct": m["all"]["optimal_pct"], "value_mae": m["all"]["value_mae"]}
    args.out.with_suffix(".json").write_text(json.dumps(summary, indent=2) + "\n")
    print(json.dumps(summary), flush=True)


if __name__ == "__main__":
    main()
