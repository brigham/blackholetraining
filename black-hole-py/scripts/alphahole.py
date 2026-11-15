"""AlphaHole: tabula-rasa AlphaZero self-play loop for 6-row Black Hole.

One process drives the whole loop (see ALPHAHOLE_PLAN.md, Phase 2):

    gen_k.bhn --(Go cmd/selfplay)--> selfplay/gen_k.npz --(train on replay window)--> gen_{k+1}.bhn
        ^                                                                                   |
        +---------------- scripts/az_eval.py (fast every gen, full every N) <---------------+

Starts from a random net. Training sees only self-play data: the opening book
and the eval set's labels are used solely by the evaluator. Value targets are
tanh(mover_margin / vscale), optionally blended with the root search value q;
with --exact-empties E, positions with <= E empties instead use their exact
value from the rules-only solver (no book). --prandom adds one random move to
some games so endgames come from more than the net's own line of play; the
positions before it are dropped or (--prerand policy) kept as policy targets.
With --wdl W (arch with '-wdl') a win/draw/loss head is trained on the same
targets' result, and search values positions by result first, margin second.
policy targets are root visit distributions from full (not playout-capped)
searches. Every generation's weights, optimizer state, data and eval report are
kept under runs/alphahole/<run>/, and rerunning the same command resumes.

Usage:
  uv run python scripts/alphahole.py --run p0 --gens 50
  uv run python scripts/alphahole.py --run smoke --gens 2 --games 200 --eval-every 0
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from black_hole.az_net import (CELLS, VALUE_SCALE, augment_batch, encode_obs, make_net, net_from_bhn,
                               net_planes, save_bhn)

ROOT = Path(__file__).resolve().parent.parent
GO_DIR = ROOT.parent / "black-hole-go"
RUNS = ROOT / "runs" / "alphahole"

# Flags that define a run; changing them on resume is refused (pass --force-config to override).
RUN_KEYS = ("k", "vscale", "seed", "arch", "wdl")


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--run", required=True, help="run name (directory under runs/alphahole/)")
    ap.add_argument("--gens", type=int, required=True, help="train until this generation exists")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--init", type=Path,
                    help="warm start: gen 0 is this .bhn (e.g. another run's generation) instead of a random net")
    ap.add_argument("--arch", default="plain",
                    help="net architecture: 'plain' (shipped AZNet shape) or 'res<blocks>x<ch>', e.g. res6x64; "
                         "add '-v<N>' for an N-channel value head, '-wdl' for a win/draw/loss head and "
                         "'-o1' / '-o2' for v1 (mover-relative) or v2 (safe-piece) encoding, e.g. plain-v8-wdl-o2")
    # Self-play.
    ap.add_argument("--games", type=int, default=2000, help="self-play games per generation")
    ap.add_argument("--sims", type=int, default=200, help="full-search simulations")
    ap.add_argument("--fastsims", type=int, default=50, help="playout-capped search simulations")
    ap.add_argument("--pfull", type=float, default=0.25, help="probability of a full search")
    ap.add_argument("--k", type=int, default=1, help="exact-solve handoff (1 = rules only, pure)")
    ap.add_argument("--c", type=float, default=1.6, help="PUCT constant")
    ap.add_argument("--alpha", type=float, default=0.8, help="root Dirichlet alpha")
    ap.add_argument("--eps", type=float, default=0.25, help="root Dirichlet weight")
    ap.add_argument("--tempmoves", type=int, default=6, help="sample moves by visits for plies < this")
    ap.add_argument("--workers", type=int, default=os.cpu_count())
    ap.add_argument("--exact-empties", type=int, default=0,
                    help="value target = exact solved value for positions with <= this many empties "
                         "(rules-only solver; 0 = game result everywhere)")
    ap.add_argument("--horizon-z", action="store_true",
                    help="with --exact-empties E: earlier positions get the exact value of the game's first "
                         "position at <= E empties instead of its final margin (no late-game play noise)")
    ap.add_argument("--prandom", type=float, default=0.0,
                    help="probability a self-play game plays one uniformly random move (endgame diversity)")
    ap.add_argument("--randmaxply", type=int, default=16, help="latest ply for the --prandom move")
    ap.add_argument("--prerand", choices=("drop", "policy"), default="drop",
                    help="positions before a game's random move (their z is distorted): drop them, "
                         "or keep them as policy-only targets with the value loss masked")
    # Training.
    ap.add_argument("--window", type=int, default=400_000, help="replay window (positions)")
    ap.add_argument("--reuse", type=float, default=4.0,
                    help="target times each new position is sampled while in the window")
    ap.add_argument("--min-steps", type=int, default=100)
    ap.add_argument("--batch", type=int, default=512)
    ap.add_argument("--lr", type=float, default=2e-3)
    ap.add_argument("--lr-schedule", default="",
                    help="per-generation lr overriding --lr, e.g. '0:2e-3,25:5e-4,35:1e-4' "
                         "(training gen g uses the entry with the largest start <= g)")
    ap.add_argument("--wd", type=float, default=1e-4)
    ap.add_argument("--q-weight", type=float, default=0.0,
                    help="value target = (1-w)*tanh(z/vscale) + w*q")
    ap.add_argument("--vscale", type=float, default=VALUE_SCALE)
    ap.add_argument("--wdl", type=float, default=0.0,
                    help="search on win/draw/loss first, margin second: a position is worth "
                         "(1-W)*(P(win)-P(loss)) + W*margin value (needs an arch with '-wdl'; 0 = off)")
    ap.add_argument("--device", default="auto")
    # Evaluation.
    ap.add_argument("--eval-every", type=int, default=1, help="fast eval every N gens (0 = never)")
    ap.add_argument("--full-every", type=int, default=10, help="full eval every N gens (0 = never)")
    ap.add_argument("--wandb", action="store_true")
    ap.add_argument("--force-config", action="store_true")
    return ap.parse_args()


def pick_device(name: str) -> str:
    if name != "auto":
        return name
    if torch.cuda.is_available():
        return "cuda"
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def go_build(name: str) -> Path:
    path = GO_DIR / "bin" / name
    subprocess.run(["go", "build", "-o", str(path), f"./cmd/{name}"], cwd=GO_DIR, check=True)
    return path


def bhn(run: Path, gen: int) -> Path:
    return run / f"gen_{gen:03d}.bhn"


def latest_gen(run: Path) -> int:
    gens = [int(p.stem.split("_")[1]) for p in run.glob("gen_*.bhn")]
    return max(gens) if gens else -1


# ---------------------------------------------------------------- self-play

def selfplay(args, run: Path, gen: int, selfplay_bin: Path) -> Path:
    """Generate gen's self-play data (JSONL from Go), cached as npz."""
    out_dir = run / "selfplay"
    out_dir.mkdir(exist_ok=True)
    npz = out_dir / f"gen_{gen:03d}.npz"
    if npz.exists():
        return npz
    jsonl = out_dir / f"gen_{gen:03d}.jsonl"
    cmd = [str(selfplay_bin), "-weights", str(bhn(run, gen)), "-games", str(args.games),
           "-sims", str(args.sims), "-fastsims", str(args.fastsims), "-pfull", str(args.pfull),
           "-k", str(args.k), "-c", str(args.c), "-alpha", str(args.alpha), "-eps", str(args.eps),
           "-tempmoves", str(args.tempmoves), "-tanh", "-vscale", str(args.vscale),
           "-workers", str(args.workers), "-seed", str(args.seed * 1_000_000 + gen * 10_000),
           "-exactempties", str(args.exact_empties), "-prandom", str(args.prandom),
           "-randmaxply", str(args.randmaxply), "-wdl", str(args.wdl), "-out", str(jsonl)]
    if args.horizon_z:
        cmd.append("-horizonz")
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        sys.stderr.write(proc.stdout + proc.stderr)
        raise SystemExit(f"selfplay failed for gen {gen}")
    lines = proc.stdout.strip().splitlines()
    done = next((i for i, l in enumerate(lines) if l.startswith("Done:")), len(lines) - 2)
    print("    " + "\n    ".join(lines[done:]))
    data = parse_selfplay(jsonl)
    np.savez_compressed(npz, **data)
    jsonl.unlink()  # npz holds everything; the JSONL is ~10x larger
    return npz


def parse_selfplay(path: Path) -> dict:
    cells, p1, pi, legal, full, z, q, ply, exact, rand, novalue = [], [], [], [], [], [], [], [], [], [], []
    with open(path) as f:
        for line in f:
            e = json.loads(line)
            moves = np.asarray(e["moves"], dtype=np.int64)
            visits = np.asarray(e["visits"], dtype=np.float32)
            target = np.zeros(CELLS, dtype=np.float32)
            mask = np.zeros(CELLS, dtype=bool)
            tot = visits.sum()
            if tot > 0:
                target[moves] = visits / tot
            mask[moves] = True
            cells.append(e["cells"])
            p1.append(1 if e["next_move"] > 0 else 0)
            pi.append(target)
            legal.append(mask)
            full.append(bool(e.get("full", True)) and tot > 0)
            z.append(e["z"])
            q.append(e.get("q", 0.0))
            ply.append(e.get("ply", -1))
            exact.append(bool(e.get("exact", False)))
            rand.append(bool(e.get("rand", False)))
            novalue.append(bool(e.get("novalue", False)))
    return {
        "cells": np.asarray(cells, dtype=np.int8),
        "p1": np.asarray(p1, dtype=np.int8),
        "pi": np.stack(pi),
        "legal": np.stack(legal),
        "full": np.asarray(full, dtype=bool),
        "z": np.asarray(z, dtype=np.int16),
        "q": np.asarray(q, dtype=np.float32),
        "ply": np.asarray(ply, dtype=np.int8),
        "exact": np.asarray(exact, dtype=bool),  # z is the position's exact value
        "rand": np.asarray(rand, dtype=bool),    # game took a random move earlier
        "novalue": np.asarray(novalue, dtype=bool),  # z distorted by a later random move
    }


def load_window(run: Path, upto_gen: int, window: int) -> tuple[dict, int]:
    """Concatenate the newest self-play generations, up to `window` positions."""
    parts, total, g = [], 0, upto_gen
    while g >= 0 and total < window:
        d = dict(np.load(run / "selfplay" / f"gen_{g:03d}.npz"))
        for k in ("exact", "rand", "novalue"):  # absent in older data
            d.setdefault(k, np.zeros(len(d["z"]), dtype=bool))
        parts.append(d)
        total += len(d["z"])
        g -= 1
    data = {k: np.concatenate([p[k] for p in reversed(parts)]) for k in parts[0]}
    if total > window:
        data = {k: v[-window:] for k, v in data.items()}
    return data, len(parts[0]["z"])


# ---------------------------------------------------------------- training

def lr_for(args, gen: int) -> float:
    """The learning rate for training gen -> gen+1 (--lr-schedule, else --lr)."""
    lr = args.lr
    if args.lr_schedule:
        for start, val in sorted((int(a), float(b)) for a, b in
                                 (item.split(":") for item in args.lr_schedule.split(","))):
            if start <= gen:
                lr = val
    return lr


def train_gen(args, run: Path, gen: int, device: str) -> dict:
    """Train gen -> gen+1 on the replay window; returns training stats."""
    net = net_from_bhn(bhn(run, gen)).to(device)
    planes = net_planes(net)
    lr = lr_for(args, gen)
    opt = torch.optim.AdamW(net.parameters(), lr=lr, weight_decay=args.wd)
    ckpt = run / f"gen_{gen:03d}.pt"
    if ckpt.exists():
        state = torch.load(ckpt, map_location=device)
        net.load_state_dict(state["model"])
        opt.load_state_dict(state["opt"])
        for group in opt.param_groups:  # allow changing lr/wd on resume
            group["lr"], group["weight_decay"] = lr, args.wd

    data, new = load_window(run, gen, args.window)
    if args.prerand == "drop":
        keep = ~data["novalue"]
        new -= int((~keep[-new:]).sum())
        data = {k: v[keep] for k, v in data.items()}
    n = len(data["z"])
    steps = max(args.min_steps, int(args.reuse * new / args.batch))
    persp = np.where(data["p1"] == 1, 1.0, -1.0).astype(np.float32)
    vt = np.tanh(persp * data["z"].astype(np.float32) / args.vscale)
    if args.q_weight:  # exact labels need no blending
        vt = np.where(data["exact"], vt, (1 - args.q_weight) * vt + args.q_weight * data["q"])
    vt = vt.astype(np.float32)
    # WDL class from the (unblended) target's result: win/draw/loss = 0/1/2, mover's view.
    wdl_cls = (1 - np.sign(persp * data["z"])).astype(np.int64)

    rng = np.random.default_rng(args.seed * 1_000_003 + gen)
    net.train()
    sums = {"policy_ce": 0.0, "value_mse": 0.0, "wdl_ce": 0.0, "policy_n": 0}
    t0 = time.time()
    for _ in range(steps):
        idx = rng.integers(0, n, size=args.batch)
        cells, pi, legal = augment_batch(data["cells"][idx], data["pi"][idx], data["legal"][idx], rng)
        obs = torch.from_numpy(encode_obs(planes, cells, data["p1"][idx])).to(device)
        pi_t = torch.from_numpy(np.ascontiguousarray(pi)).to(device)
        legal_t = torch.from_numpy(np.ascontiguousarray(legal)).to(device)
        full_t = torch.from_numpy(data["full"][idx]).to(device)
        vt_t = torch.from_numpy(vt[idx]).to(device)
        vmask_t = torch.from_numpy(~data["novalue"][idx]).to(device)

        logits, v = net(obs)
        logp = F.log_softmax(logits.masked_fill(~legal_t, -1e9), dim=1)
        ce = -(pi_t * logp).sum(1)
        nfull = full_t.sum()
        ploss = (ce * full_t).sum() / nfull.clamp(min=1)
        verr = (v[:, 0] - vt_t).square() * vmask_t
        vloss = verr.sum() / vmask_t.sum().clamp(min=1)
        loss = ploss + vloss
        if v.shape[1] == 4:  # WDL head
            cls_t = torch.from_numpy(wdl_cls[idx]).to(device)
            wce = F.cross_entropy(v[:, 1:], cls_t, reduction="none") * vmask_t
            wloss = wce.sum() / vmask_t.sum().clamp(min=1)
            loss = loss + wloss
            sums["wdl_ce"] += wloss.item()
        opt.zero_grad(set_to_none=True)
        loss.backward()
        opt.step()
        sums["policy_ce"] += ploss.item() * int(nfull)
        sums["policy_n"] += int(nfull)
        sums["value_mse"] += vloss.item()

    net.eval()
    net.cpu()
    save_bhn(net, bhn(run, gen + 1))
    torch.save({"model": net.state_dict(), "opt": opt.state_dict()}, run / f"gen_{gen + 1:03d}.pt")
    return {
        "lr": lr,
        "train_positions": n,
        "new_positions": new,
        "steps": steps,
        "policy_ce": sums["policy_ce"] / max(sums["policy_n"], 1),
        "value_mse": sums["value_mse"] / steps,
        "wdl_ce": sums["wdl_ce"] / steps,
        "train_s": round(time.time() - t0, 1),
        "selfplay_z_mean": float(data["z"][-new:].mean()),
        "selfplay_draw_pct": float(100 * (data["z"][-new:] == 0).mean()),
        "selfplay_exact_pct": float(100 * data["exact"][-new:].mean()),
        "selfplay_rand_pct": float(100 * data["rand"][-new:].mean()),
        "selfplay_novalue_pct": float(100 * data["novalue"][-new:].mean()),
    }


# ---------------------------------------------------------------- evaluation

def evaluate(args, run: Path, gen: int, tier: str) -> dict:
    report = run / f"gen_{gen:03d}.eval_{tier}.json"
    if not report.exists():
        cmd = [sys.executable, str(ROOT / "scripts" / "az_eval.py"), "--weights", str(bhn(run, gen)),
               "--tier", tier, "--k", str(args.k), "--vscale", str(args.vscale),
               "--value-transform", "tanh", "--wdl", str(args.wdl), "--out", str(report)]
        if gen > 0:
            cmd += ["--prev", str(bhn(run, gen - 1))]
        subprocess.run(cmd, cwd=ROOT, check=True, stdout=subprocess.DEVNULL)
    r = json.loads(report.read_text())
    m = {f"{tier}/raw_optimal_pct": r["raw"]["all"]["optimal_pct"],
         f"{tier}/raw_flip_pct": r["raw"]["all"]["flip_pct"],
         f"{tier}/raw_regret": r["raw"]["all"]["regret"],
         f"{tier}/value_mae": r["raw"]["all"]["value_mae"],
         f"{tier}/value_winner_pct": r["raw"]["all"]["value_sign_pct"]}
    if "wdl_result_pct" in r["raw"]["all"]:
        m[f"{tier}/wdl_result_pct"] = r["raw"]["all"]["wdl_result_pct"]
    for res in r["search"]["results"]:
        if res["strategy"].startswith("net/"):
            s = res["strategy"].replace("/", "")
            m[f"{tier}/{s}_optimal_pct"] = res["all"]["optimal_pct"]
            m[f"{tier}/{s}_flip_pct"] = res["all"]["flip_pct"]
            m[f"{tier}/{s}_regret"] = res["all"]["regret"]
    for name, a in r.get("arena", {}).items():
        s = a["summary"]
        m[f"{tier}/arena_{name}_score_pct"] = s["score_pct"]
        if s.get("elo_diff") is not None:
            m[f"{tier}/arena_{name}_elo"] = s["elo_diff"]
        if s.get("mean_vs_exact") is not None:
            m[f"{tier}/arena_{name}_vs_exact"] = s["mean_vs_exact"]
    return m


# ---------------------------------------------------------------- main loop

def main() -> None:
    args = parse_args()
    sys.stdout.reconfigure(line_buffering=True)  # progress shows up promptly when logged to a file
    run = RUNS / args.run
    run.mkdir(parents=True, exist_ok=True)
    device = pick_device(args.device)

    if (args.wdl > 0) != ("wdl" in args.arch.split("-")):
        raise SystemExit("--wdl > 0 and an arch with '-wdl' go together")
    cfg_path = run / "config.json"
    cfg = {k: (str(v) if isinstance(v, Path) else v) for k, v in vars(args).items()}
    if cfg_path.exists() and not args.force_config:
        old = json.loads(cfg_path.read_text())
        old.setdefault("arch", "plain")  # runs predating --arch
        old.setdefault("wdl", 0.0)  # runs predating --wdl
        changed = [k for k in RUN_KEYS if old.get(k) != cfg[k]]
        if changed:
            raise SystemExit(f"run {args.run} was started with different {changed}; use --force-config")
    git = subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True, cwd=ROOT)
    cfg["git"] = git.stdout.strip()
    cfg_path.write_text(json.dumps(cfg, indent=2) + "\n")

    selfplay_bin = go_build("selfplay")
    for name in ("labeled_eval", "arena", "strat_curve"):
        go_build(name)

    if latest_gen(run) < 0:
        if args.init:
            net = net_from_bhn(args.init)
            if net_planes(net) != net_planes(make_net(args.arch)):
                raise SystemExit(f"--init {args.init} does not match --arch {args.arch}")
            save_bhn(net, bhn(run, 0))
            print(f"warm start from {args.init} -> {bhn(run, 0)}")
        else:
            torch.manual_seed(args.seed)
            save_bhn(make_net(args.arch), bhn(run, 0))
            print(f"initialized random net -> {bhn(run, 0)}")

    wb = None
    if args.wandb:
        import wandb
        wb = wandb.init(project="alphahole", name=args.run, id=f"alphahole-{args.run}",
                        resume="allow", config=cfg)

    metrics_path = run / "metrics.jsonl"
    elo = 0.0
    if metrics_path.exists():
        lines = metrics_path.read_text().splitlines()
        if lines:
            elo = json.loads(lines[-1]).get("elo_chain", 0.0)

    print(f"run={run}  device={device}")
    while (gen := latest_gen(run)) < args.gens:
        t0 = time.time()
        print(f"gen {gen} -> {gen + 1}")
        print("  self-play ...")
        selfplay(args, run, gen, selfplay_bin)
        t_sp = time.time() - t0
        print("  train ...")
        stats = train_gen(args, run, gen, device)
        stats["selfplay_s"] = round(t_sp, 1)
        new = gen + 1
        m: dict = {"gen": new, **stats}
        if args.eval_every and new % args.eval_every == 0:
            print("  eval (fast) ...")
            t1 = time.time()
            m.update(evaluate(args, run, new, "fast"))
            m["eval_s"] = round(time.time() - t1, 1)
            elo += m.get("fast/arena_prev_elo", 0.0)
        if args.full_every and new % args.full_every == 0:
            print("  eval (full) ...")
            m.update(evaluate(args, run, new, "full"))
        m["elo_chain"] = elo
        m["gen_s"] = round(time.time() - t0, 1)
        with open(metrics_path, "a") as f:
            f.write(json.dumps(m) + "\n")
        if wb:
            wb.log(m, step=new)
        wdl = f"  wdl ce {m['wdl_ce']:.3f}" if args.wdl else ""
        summary = (f"  gen {new}: ce {m['policy_ce']:.3f}  vmse {m['value_mse']:.4f}{wdl}  "
                   f"sp {m['selfplay_s']:.0f}s  train {m['train_s']:.0f}s")
        if "fast/raw_optimal_pct" in m:
            summary += (f"  | raw opt {m['fast/raw_optimal_pct']:.1f}%  search opt "
                        f"{m.get('fast/net200_optimal_pct', float('nan')):.1f}%  "
                        f"vs prev {m.get('fast/arena_prev_score_pct', float('nan')):.0f}%  elo {elo:+.0f}")
        print(summary)


if __name__ == "__main__":
    main()
