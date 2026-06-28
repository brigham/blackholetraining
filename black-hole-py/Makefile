.PHONY: help train-last replay-training

help:
	@printf 'Available targets:\n'
	@printf '  train-last                    Replay the latest train2 invocation\n'
	@printf '  replay-training MODEL=<path>  Replay a specific model JSON or ZIP\n'

train-last:
	uv run scripts/replay_training.py --latest

replay-training:
	@test -n "$(MODEL)" || { echo 'Usage: make replay-training MODEL=models/name.json' >&2; exit 2; }
	uv run scripts/replay_training.py "$(MODEL)"
