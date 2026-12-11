# Black Hole

Play Walter Joris’s two-player number game, explore an exact opening book, or
train an opponent. This repository contains the web game, its exact solver, and
the tools used to study and train Black Hole players.

- [Play Black Hole](https://playblackhole.com/)
- [Game rules and credits](https://playblackhole.com/#/rules)
- [Download the six-row opening book](https://huggingface.co/datasets/brighamb/black-hole-opening-book)

## Run the web game locally

Install Go 1.26 or later and Node.js 22.12 or later. From the repository root:

```sh
npm --prefix black-hole-board ci
npm --prefix black-hole-board run build
npm --prefix black-hole-ts ci
npm --prefix black-hole-ts run build:solver -- --book
npm --prefix black-hole-ts run dev
```

The solver build also generates the five-row book required by Vite. Open the
address printed by Vite. See the [web app README](black-hole-ts/README.md)
for optional opening-book assets and production builds.

## Explore the data or run a model

The [opening-book guide](opening-book/README.md#use-the-public-opening-book)
shows how to download and read the published Parquet files. The book contains
exact move scores for 6,938,072 positions through ply 6 and is licensed under
CC BY 4.0.

To give the local web game the six-row opening book, run these commands from
the repository root with `uv` and Go installed:

```sh
uvx hf download brighamb/black-hole-opening-book --repo-type dataset \
  --include 'ply-*.parquet' --local-dir opening-book/downloaded
uv run --with numpy --with pyarrow opening-book/import_parquet.py
```

The importer builds and verifies the web book in
`black-hole-ts/public/books/solver6/v3/`. Pass `--force` to replace an existing book.

The three neural opponents are available on Hugging Face as `.bhn` weights.

| Opponent | Hugging Face | Weights file |
| --- | --- | --- |
| Singularity | [black-hole-singularity](https://huggingface.co/brighamb/black-hole-singularity) | `aznet.bhn` |
| AlphaVoid | [black-hole-alphavoid](https://huggingface.co/brighamb/black-hole-alphavoid) | `alphahole.bhn` |
| AlphaVoid II | [black-hole-alphavoid-ii](https://huggingface.co/brighamb/black-hole-alphavoid-ii) | `alphahole2.bhn` |

To download Singularity and play one local self-play game, run these commands
from the repository root:

```sh
uvx hf download brighamb/black-hole-singularity aznet.bhn --local-dir ./weights
cd black-hole-go
go run ./cmd/selfplay -weights ../weights/aznet.bhn -games 1 -sims 16 -k 4 -out selfplay.jsonl
```

See the [neural search guide](black-hole-go/NEURAL_MCTS.md) for training,
evaluation, and the weight format.

## Repository guide

| Directory | Contents |
| --- | --- |
| [`black-hole-ts/`](black-hole-ts/) | Web game and its Go WebAssembly integration |
| [`black-hole-board/`](black-hole-board/) | Reusable TypeScript game and React board components |
| [`black-hole-go/`](black-hole-go/) | Exact solver, neural search, and opening-book build tools |
| [`black-hole-py/`](black-hole-py/) | Python environment, training, and model export |
| [`black-hole-rust/`](black-hole-rust/) | Rust solver and distributed worker |
| [`opening-book/`](opening-book/) | Opening-book downloads, export, and dataset documentation |
| [`docs/`](docs/) | Strategy analyses and experiment reports |
| [`black-hole-video/`](black-hole-video/) | Source for the project’s explainer video |

## License

The project’s original source code and documentation are available under the
[MIT License](LICENSE). Existing subproject notices apply to their respective
files. The [opening-book dataset](opening-book/dataset-card.md#license-and-attribution)
and the three released model weights listed above are CC BY 4.0. Third-party
media is subject to its applicable license.
