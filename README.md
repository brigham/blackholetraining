# Black Hole

Play Walter Joris’s two-player number game, explore an exact opening book, or
train an opponent. This repository contains the web game, its exact solver, and
the tools used to study and train Black Hole players.

- [Play Black Hole](https://playblackhole.com/)
- [Game rules and credits](https://playblackhole.com/#/rules)
- [Download the six-row opening book](https://huggingface.co/datasets/brighamb/black-hole-opening-book)

## Quickstart

Play a six-row game against Nightmare using the published opening book. Install
Git, Go 1.26 or later, Node.js 22.12 or later, and [uv](https://docs.astral.sh/uv/getting-started/installation/).

### 1. Clone the repository

```sh
git clone https://github.com/brigham/blackholetraining.git
cd blackholetraining
```

### 2. Download and import the opening book

```sh
uvx hf download brighamb/black-hole-opening-book --repo-type dataset \
  --include 'ply-*.parquet' --local-dir opening-book/downloaded
uv run --with numpy --with pyarrow opening-book/import_parquet.py
```

Wait for the importer to report `complete through ply 6`. It writes the web
book to `black-hole-ts/public/books/solver6/v3/`. Pass `--force` to replace an
existing book.

### 3. Start the game

```sh
npm --prefix black-hole-board ci
npm --prefix black-hole-board run build
npm --prefix black-hole-ts ci
npm --prefix black-hole-ts run build:solver -- --book
npm --prefix black-hole-ts run dev
```

Open the **Local** URL printed by Vite. Select **Explore**, then **Challenge
Nightmare**, and place your first piece. Nightmare uses the imported book for
positions through ply 6, then searches with the exact solver.

The `--book` flag generates the separate five-row book that Vite needs to
start. See the [web app README](black-hole-ts/README.md) for production builds.

## Explore the data or run a model

The [opening-book guide](opening-book/README.md#use-the-public-opening-book)
shows how to download and read the published Parquet files. The book contains
exact move scores for 6,938,072 positions through ply 6 and is licensed under
CC BY 4.0.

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
