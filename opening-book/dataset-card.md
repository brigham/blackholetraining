---
pretty_name: Black Hole Opening Book (6 rows)
license: cc-by-4.0
configs:
  - config_name: default
    data_files:
      - split: book
        path: "ply-*.parquet"
---

# Black Hole Opening Book

Exact move scores for the six-row Black Hole board game. The dataset covers
6,938,072 positions through the first six moves, with one row per position
up to rotation and reflection. Files are grouped by `ply` (moves already played).

## Game rules

Walter Joris created Black Hole. Brigham Brown discovered the game through Ben
Orlin, who wrote about it on his blog and included it in his book.
[Orlin's Black Hole write-up](https://mathwithbaddrawings.com/2020/04/22/six-strategic-games-from-a-strange-and-bottomless-mind/)
· [*Math Games with Bad Drawings*](https://www.hachettebookgroup.com/titles/ben-orlin/math-games-with-bad-drawings/9780762499854/)

Two players alternate placing their own numbers 1 through 10, in order, on any
empty cell of a 21-cell triangle. Blue (Player 1) goes first. After 20 moves, the
one empty cell becomes the black hole. Pieces immediately adjacent to it are
removed. The player with the higher sum of remaining pieces wins. Equal sums
are a draw. The dataset's final margin is Blue's remaining sum minus Player 2's.

See the [rules and credits on Play Black Hole](https://playblackhole.com/#/rules).

## Dataset columns

| Column | Meaning |
| --- | --- |
| `ply` | Number of moves already played, from 0 to 6. |
| `cells` | The 21 signed cell values in the canonical orientation. Zero is empty, positive values belong to Player 1, and negative values to Player 2. |
| `move_scores` | A list of 21 values indexed the same way as `cells`. An occupied cell has `null`. Every legal move has its exact final margin with optimal play from both players. Positive scores favor Player 1. |

## Canonical orientation

Number cells from 0 through 20, starting at the top and reading each row from
left to right. At zero-based row `r` and column `c`, the cell index is
`r * (r + 1) // 2 + c`. Label that cell with coordinates `(5 - r, r - c, c)`.
The six permutations of the three coordinates describe the six symmetries of
the triangle.

For each permutation, fill each output cell with the input value at its
permuted coordinates. For example, `102` fills output cell `(i, j, k)` from
input cell `(j, i, k)`. Pick the lexicographically smallest list by comparing
**signed integers**, starting at cell 0. For ties, use the first permutation in
`012, 021, 102, 120, 201, 210`. Apply that same permutation to the score list.
To return scores in the input board's orientation, apply the inverse mapping.

For example, take a board with `+1` in cell 4 and `-1` in cell 7. The canonical
orientation uses permutation `102` and puts `+1` in cell 11 and `-1` in cell 7.
Input cell 8 maps to canonical cell 12, so a lookup uses `move_scores[12]`
to get the score for playing at cell 8 on the input board.

The scores come from the [Black Hole exact solver](https://github.com/brigham/blackholetraining/tree/main/black-hole-go).

## License and attribution

The opening-book dataset is licensed under [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/).

Suggested credit: *Black Hole Opening Book (6 rows) by Brigham Brown, CC BY 4.0.*
When sharing the dataset, link to the source and license and indicate any changes.
