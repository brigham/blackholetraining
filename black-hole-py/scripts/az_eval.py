"""Evaluate one AlphaHole net generation against exact ground truth.

Tiers (see ALPHAHOLE_PLAN.md, Phase 1):

  fast  (every generation, ~1 min)
    * raw policy/value metrics over the whole eval set (no search, Python)
    * net-guided search on a per-ply subset (black-hole-go labeled_eval)
    * arena vs the previous generation, if --prev is given

  full  (every ~10 generations / candidates; minutes)
    * search over the whole eval set at two budgets
    * arena vs random, vs the shipped net (same search settings), and vs
      perfect play -- the headline "points lost vs perfect" number -- and vs
      RuleBot (cmd/strat_curve), the rule-based bot

The eval set (scripts/build_az_evalset.py) and the opening book are used only
to grade; nothing here feeds training. Writes one JSON report.

Usage:
  uv run python scripts/az_eval.py --weights runs/x/gen_010.bhn --prev runs/x/gen_009.bhn
  uv run python scripts/az_eval.py --weights shipped --tier full --value-transform clip
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import torch

from black_hole.az_eval import load_labeled, random_baseline, raw_metrics
from black_hole.az_net import VALUE_SCALE, net_from_bhn

ROOT = Path(__file__).resolve().parent.parent
GO_DIR = ROOT.parent / "black-hole-go"
SHIPPED_BHN = GO_DIR / "pkg" / "blackhole" / "weights" / "aznet.bhn"
DEFAULT_EVALSET = ROOT / "runs" / "evalset_v1.jsonl"
BOOK = ROOT.parent / "opening-book" / "book_v3.jsonl"
GO_CMDS = ("labeled_eval", "arena", "strat_curve")  # strat_curve: the arena's RuleBot player


def go_bin(name: str, rebuild: bool) -> Path:
    path = GO_DIR / "bin" / name
    if rebuild or not path.exists():
        subprocess.run(["go", "build", "-o", str(path), f"./cmd/{name}"], cwd=GO_DIR, check=True)
    return path


def resolve_weights(w: str) -> Path:
    return SHIPPED_BHN if w == "shipped" else Path(w).resolve()


def run_json(cmd: list[str], tmp: Path, name: str) -> dict:
    out = tmp / f"{name}.json"
    t0 = time.time()
    proc = subprocess.run(cmd + ["-json", str(out)], cwd=GO_DIR, capture_output=True, text=True)
    if proc.returncode != 0:
        sys.stderr.write(proc.stdout + proc.stderr)
        raise SystemExit(f"{name} failed ({proc.returncode})")
    res = json.loads(out.read_text())
    res["wall_s"] = round(time.time() - t0, 1)
    return res


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--weights", required=True, help=".bhn to evaluate, or 'shipped'")
    ap.add_argument("--tier", choices=("fast", "full"), default="fast")
    ap.add_argument("--prev", help="previous generation .bhn for the arena (fast tier)")
    ap.add_argument("--evalset", type=Path, default=DEFAULT_EVALSET)
    ap.add_argument("--value-transform", choices=("tanh", "clip"), default="tanh",
                    help="how this net maps margins to values (AlphaHole: tanh; shipped: clip)")
    ap.add_argument("--vscale", type=float, default=VALUE_SCALE)
    ap.add_argument("--wdl", type=float, default=0.0,
                    help="search on win/draw/loss first, margin second, with this margin weight "
                         "(needs a WDL head; 0 = off)")
    ap.add_argument("--k", type=int, default=1, help="solver handoff (1 = rules only)")
    ap.add_argument("--sims", type=int, default=200, help="search budget (full tier adds 4x)")
    ap.add_argument("--fast-perply", type=int, default=50)
    ap.add_argument("--arena-openings", type=int, default=50)
    ap.add_argument("--perfect-openings", type=int, default=25)
    ap.add_argument("--workers", type=int, default=0, help="Go workers (0 = all CPUs)")
    ap.add_argument("--rebuild", action="store_true", help="rebuild the Go tools first")
    ap.add_argument("--out", type=Path, help="report JSON path (default: next to weights)")
    args = ap.parse_args()

    weights = resolve_weights(args.weights)
    out_path = args.out or weights.with_suffix(f".eval_{args.tier}.json")
    if args.weights == "shipped" and args.out is None:
        out_path = ROOT / "runs" / f"shipped.eval_{args.tier}.json"
    bins = {n: go_bin(n, args.rebuild) for n in GO_CMDS}
    tanh = args.value_transform == "tanh"
    workers = ["-workers", str(args.workers)] if args.workers else []
    value_flags = ["-tanh"] if tanh else []
    value_flags += ["-vscale", str(args.vscale), "-wdl", str(args.wdl)]
    net_opts = f"sims={args.sims},k={args.k},tanh={int(tanh)},vscale={args.vscale},wdl={args.wdl}"

    report: dict = {
        "weights": str(weights),
        "tier": args.tier,
        "config": {k: (str(v) if isinstance(v, Path) else v) for k, v in vars(args).items()},
    }
    t_start = time.time()

    # 1. Raw net (Python, whole eval set).
    net = net_from_bhn(weights)
    data = load_labeled(args.evalset)
    report["raw"] = raw_metrics(net, data, "cpu", args.value_transform, args.vscale)
    report["random"] = random_baseline(data)

    with tempfile.TemporaryDirectory() as tmpd:
        tmp = Path(tmpd)
        # 2. Search vs labels.
        sims = f"{args.sims}" if args.tier == "fast" else f"{args.sims},{4 * args.sims}"
        cmd = [str(bins["labeled_eval"]), "-data", str(args.evalset), "-weights", str(weights),
               "-sims", sims, "-k", str(args.k), "-noraw", *value_flags, *workers]
        if args.tier == "fast":
            cmd += ["-perply", str(args.fast_perply)]
        report["search"] = run_json(cmd, tmp, "labeled_eval")

        # 3. Arenas.
        arenas = {}
        me = f"net:w={weights},{net_opts}"

        def arena(name: str, opponent: str, openings: int, extra: list[str] | None = None):
            cmd = [str(bins["arena"]), "-a", me, "-b", opponent, "-openings", str(openings),
                   *workers, *(extra or [])]
            arenas[name] = run_json(cmd, tmp, f"arena_{name}")

        if args.prev:
            prev = resolve_weights(args.prev)
            arena("prev", f"net:w={prev},{net_opts}", args.arena_openings, ["-book", str(BOOK)])
        if args.tier == "full":
            arena("random", "random", args.arena_openings)
            if weights != SHIPPED_BHN:
                # Shipped net under the same search budget/K, with its own (clip) value map.
                arena("shipped", f"net:w={SHIPPED_BHN},sims={args.sims},k={args.k}",
                      args.arena_openings, ["-book", str(BOOK)])
            arena("perfect", "perfect", args.perfect_openings, ["-book", str(BOOK)])
            arena("rulebot", "strat:s=rule", args.arena_openings, ["-book", str(BOOK)])
        report["arena"] = arenas

    report["wall_s"] = round(time.time() - t_start, 1)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2) + "\n")
    print_summary(report)
    print(f"\nreport: {out_path}")


def print_summary(r: dict) -> None:
    def row(name, s):
        extra = ""
        if s.get("value_mae") is not None:
            extra = f"  value_mae {s['value_mae']:.3f}  winner {s['value_sign_pct']:.1f}%"
        print(f"  {name:<16} n={s['n']:<5} optimal {s['optimal_pct']:5.1f}%  flip {s['flip_pct']:5.1f}%"
              f"  regret {s['regret']:.3f}{extra}")

    print(f"{r['weights']}  [{r['tier']}]  {r['wall_s']}s")
    row("random", r["random"]["all"])
    row("raw net", r["raw"]["all"])
    for res in r["search"]["results"]:
        s = res["all"]
        name = "random (subset)" if res["strategy"] == "random" else res["strategy"]
        row(name, {"n": s["n"], "optimal_pct": s["optimal_pct"],
                              "flip_pct": s["flip_pct"], "regret": s["regret"]})
    for name, a in r["arena"].items():
        s = a["summary"]
        line = (f"  arena vs {name:<8} {s['wins']}-{s['draws']}-{s['losses']}  score {s['score_pct']:.1f}%"
                f"  margin {s['mean_margin']:+.2f}")
        if s.get("mean_vs_exact") is not None:
            line += f"  vs-exact {s['mean_vs_exact']:+.2f} (result drop {s['result_drop_pct']:.1f}%)"
        print(line)


if __name__ == "__main__":
    torch.set_num_threads(4)
    main()
