.PHONY: help train-last replay-training alphahole-h13 alphahole-c2 alphahole-hw alphahole-distill-r4 alphahole-r4

help:
	@printf 'Available targets:\n'
	@printf '  train-last                    Replay the latest train2 invocation\n'
	@printf '  replay-training MODEL=<path>  Replay a specific model JSON or ZIP\n'
	@printf '  alphahole-h13                 AlphaHole run h13 from scratch (o2 recipe + exact labels to 13 empties + horizon z)\n'
	@printf '  alphahole-c2 / alphahole-hw   A/B from shipped o2 gen 45: old recipe (control) vs h13 recipe\n'
	@printf '  alphahole-distill-r4          v2: distill res4x48-v8-o2 from the o2 + c2 self-play data\n'
	@printf '  alphahole-r4                  v2: continue self-play with that net (o2 recipe); resumable\n'

train-last:
	uv run scripts/replay_training.py --latest

replay-training:
	@test -n "$(MODEL)" || { echo 'Usage: make replay-training MODEL=models/name.json' >&2; exit 2; }
	uv run scripts/replay_training.py "$(MODEL)"

# AlphaHole runs (scripts/alphahole.py; ALPHAHOLE_PLAN.md). Rerunning resumes.
O2_FLAGS = --arch plain-v8-o2 --vscale 2 --games 2000 --sims 200 --fastsims 50 --pfull 0.25 \
	--k 1 --alpha 0.8 --tempmoves 6 --lr-schedule 0:2e-3,25:5e-4,35:1e-4

alphahole-h13:
	uv run python scripts/alphahole.py --run h13 --gens 45 $(O2_FLAGS) --exact-empties 13 --horizon-z

# A/B warm-started from the shipped AlphaHole (o2 gen 45), equal generations.
O2_GEN45 = runs/alphahole/o2/gen_045.bhn
WARM_FLAGS = --gens 30 --init $(O2_GEN45) --arch plain-v8-o2 --vscale 2 --games 2000 --sims 200 \
	--fastsims 50 --pfull 0.25 --k 1 --alpha 0.8 --tempmoves 6 --lr-schedule 0:5e-4,20:1e-4 --workers 5

alphahole-c2:
	uv run python scripts/alphahole.py --run c2 $(WARM_FLAGS) --exact-empties 6

alphahole-hw:
	uv run python scripts/alphahole.py --run hw $(WARM_FLAGS) --exact-empties 13 --horizon-z

# v2: residual tower (res4x48-v8-o2), bootstrapped from the o2 lineage's self-play data.
R4_INIT = runs/alphahole/distill/res4x48-v8-o2.bhn

alphahole-distill-r4:
	uv run python -m scripts.distill_az --arch res4x48-v8-o2 --data o2:26-44 c2:0-22 --steps 30000 --out $(R4_INIT)

alphahole-r4:
	uv run python scripts/alphahole.py --run r4 --gens 30 --init $(R4_INIT) --arch res4x48-v8-o2 --vscale 2 \
		--games 2000 --sims 200 --fastsims 50 --pfull 0.25 --k 1 --alpha 0.8 --tempmoves 6 --exact-empties 6 \
		--lr-schedule 0:5e-4,15:2e-4,25:1e-4
