# @brigh-am/black-hole-board

Reusable **Black Hole** board: the pure game data model plus React SVG
illustration components. Designed to be shared by the game and by blog posts that
illustrate game concepts — with **no AI, solver, or WASM** pulled in.

## What's inside

- **Pure data model** — `Board`, `around`, `isSafe`, scoring. Zero dependencies.
  Import without React via the `/game` subpath.
- **`<IllustrationBoard>`** — coordinate-based SVG renderer. Cells sit on a true
  equilateral lattice, which keeps transposition (rotation/flip) animations
  geometrically exact.
- **`<ProofTreeAnimation>`** — one empty board copies itself into every distinct
  opening; then, one opening at a time, into every distinct player-2 reply, and
  those play out perfectly at once. Click a board to zoom in and open it in
  playblackhole.com (`#/from/…`) at the move shown. Takes the games from
  `black-hole-go`'s `make proof-tree` (`docs/proof-tree.json`).
- **`<EncodingFigure>`** — how each of the project's networks sees a position (the
  first try's 21 numbers, the 23- and 26-plane CNN inputs, AlphaVoid's 28
  mover-relative planes), for any move of a game. `src/encodings.ts` ports each
  encoding exactly; it was checked against the Python envs and Go's `EncodeObsV2`.
- **Geometry + triangle symmetry helpers** — `transformBoard`, `transformCell`,
  `symmetryMatrix`, `resolveLayout` (the D3 group on `(i,j,k)` coords).
- **Themeable skins** — `classic` (default) and `handwriting` (notebook/chalkboard).
  Skins only set colors/strokes/fonts; geometry and animation never read them.

## Usage

```tsx
import { Board, IllustrationBoard } from "@brigh-am/black-hole-board";
import "@brigh-am/black-hole-board/styles.css";

let board = new Board(6);
board = board.play(0, 0).play(2, 1).play(3, 3);

<IllustrationBoard board={board} theme="classic" showSafe />;
```

Pure model only (no React):

```ts
import { Board, transformBoard } from "@brigh-am/black-hole-board/game";
```

`react` and `react-dom` are peer dependencies (>=18).

## Theming

Pass `theme="classic"` (default) or `theme="handwriting"`. Skins only set
colors/strokes/fonts via CSS variables — geometry and animation are identical
across themes. The handwriting skin draws ruled notebook paper (light) / plain
chalkboard (dark) and gives outlines a hand-drawn wobble using a dependency-free
SVG turbulence filter.

Finished games have two treatment props (on every board component) whose
defaults follow the theme:

| Prop | Options | classic | handwriting |
|------|---------|---------|-------------|
| `blackHoleStyle` | `"filled"`, `"spiral"`, `"scribble"` | `filled` | `spiral` |
| `swallowedStyle` | `"fade"`, `"strike"` (pen stroke through the digit) | `fade` | `strike` |

```tsx
<IllustrationBoard board={board} theme="handwriting" blackHoleStyle="scribble" />
```

The handwriting digits use whatever font you point `--bhb-hand-font` at (with a
cursive fallback). To get a real handwriting face, load one in your site and set
the token, e.g.:

```css
/* after @font-face / <link> for the font of your choice */
.bhb-theme-handwriting { --bhb-hand-font: "Caveat", cursive; }
```

## Develop

```sh
npm run build      # bundle to dist/ (tsup)
npm run dev        # watch
npm run typecheck
```

### Share links → moves

Turn a black-hole-ts share link (replay or puzzle) into moves for a board:

```sh
npm run -s share-to-moves -- 'https://playblackhole.com/#/replay/1.6.0b4'
# {"rows":6,"moves":[[0,0],[4,1],[2,1]]}
```

It accepts a full URL, the `#/replay/…` hash, or the bare `1.<rows>.<cells>`
payload (several at once → one line each), and replays every move so an illegal
link fails with an error. Rebuild the position with:

```ts
const board = moves.reduce((b, [r, c]) => b.play(r, c), new Board(rows));
```

Published to npm as `@brigh-am/black-hole-board`. `black-hole-ts` consumes it
via a `file:` dependency; for fast local iteration in another project, run
`npm run dev` here and `npm link <path-to-black-hole-board>` there.
