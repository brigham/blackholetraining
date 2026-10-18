# Dev sandbox

This repo develops inside a **sandboxed container** (Apple `container`) so that a
compromised dependency — across npm (3 JS subprojects), PyPI (the ML package), or
Go — or a coding agent gone wrong, can't reach anything on the host: `~/.ssh`,
`~/.aws`, tokens, shell history. Only this repo is mounted. Never ship the image.

Tooling is shared from `~/Projects/devsandbox`; this repo carries only the thin
`./dev` wrapper, `devsandbox.toml`, and `.devsandbox/Containerfile` (a small
image layer adding the x86_64 musl Rust target for the solve_v4 worker).

## Subprojects

| Path | Stack | Deps install | Dev |
|------|-------|--------------|-----|
| `black-hole-ts` | Vite + React (TS) | `npm ci` | `npm run dev` → :5173 (0.0.0.0) |
| `black-hole-ts/server` | Express (TS) | `npm ci` | `npm run dev` → :8080 |
| `black-hole-board` | tsup npm package | `npm ci` | `npm run dev` |
| `black-hole-py` | PyTorch / SB3 (uv) | `uv sync` | training scripts |
| `black-hole-go` | Go CLIs + WASM | `go build` (cached) | `make` |

## Usage

```sh
./dev doctor    # check prerequisites + resolved config
./dev           # shell in the sandbox (builds images + installs deps on first run)
./dev serve     # black-hole-ts dev server (vite --host)
./dev ip        # container IP / port mapping (reach the dev server)
./dev deps      # re-run all deps-install steps
```

First boot runs every `deps` step into native per-subproject volumes — the Python
`uv sync` pulls torch and friends, so it can take a few minutes once.

## Hardening

- npm: `.npmrc` (`ignore-scripts`, `engine-strict`, `save-exact`) in each JS
  subproject.
- Python: the deps step runs `uv sync --frozen` (reproducible, hash-pinned via
  `uv.lock`). There's no `.npmrc`-style file for uv; pip/uv can't fully block
  install-time code — the **container** is the primary defense for the Python side.

## Git: commit inside, push from the host

The sandbox has no push creds by design. Commit inside; push from the host
(IntelliJ VCS or a host terminal) where your SSH key lives.
