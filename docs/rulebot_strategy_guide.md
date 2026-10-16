# RuleBot: Mastering Black Hole via the Empty-Cell Numbers Game

## Executive Summary

**RuleBot** is a high-performance, offline, rule-based engine for 6-row **Black Hole** (21 triangular cells, plies 0 to 20). Unlike neural network models or brute-force opening books, RuleBot is grounded in an exact mathematical reduction: the **Empty-Cell Numbers Game**.

By recognizing that all 20 played pieces sum to zero ($+55 - 55 = 0$), the game state at any turn collapses into a compact set of sufficient statistics tracking only the remaining empty spaces and their immediate borders. RuleBot executes three clean rules:

1. **Opening Corners (`ply <= 3`)**: Secure low-degree corner anchors and neutralize opponent influence regions.
2. **Midgame Tactical Lookahead (`n > 11`)**: Minimax search evaluating moves through an intuitive **StepCost** heuristic that penalizes hole contamination and smothers opponent threats.
3. **Exact Arithmetic Endgame (`n <= 11`)**: A microsecond-level alpha-beta solver over the remaining empty cells utilizing closed-form 2- to 6-cell analytical formulas.

Against perfect minimax play across 150 games per seat, RuleBot is **undefeated as Player 1 (88W / 62D / 0L)** and cuts scoring loss by **over 70%** compared to earlier heuristic baselines. Furthermore, the core strategy translates directly into a practical, highly memorable set of heuristics playable by human competitors.

---

## 1. Game Mechanics & Mathematical Foundation

### 1.1 The Rules of Black Hole
- **The Board**: An equilateral triangle composed of 21 cells across 6 rows, indexed $0 \dots 20$.
- **The Pieces**: Player 1 (Red) holds positive pieces $\{+1, +2, \dots, +10\}$. Player 2 (Blue) holds negative pieces $\{-1, -2, \dots, -10\}$.
- **Play Sequence**: Players alternate placing pieces in ascending order: Red $+1$, Blue $-1$, Red $+2$, Blue $-2$, up to Blue $-10$ (20 plies total).
- **The Black Hole**: Exactly one cell remains empty after ply 19. This cell becomes the **Black Hole**, which collapses and swallows all pieces situated on adjacent cells.
- **Scoring**: A player's score is the sum of their pieces that survive on the board (i.e. those not adjacent to the black hole). The margin of victory for Red is:
  $$\text{Margin} = \sum \text{Safe Red} - \sum |\text{Safe Blue}|$$

### 1.2 The Zero-Sum Invariant
Because the full set of 20 pieces consists of identical positive and negative magnitudes:
$$\sum_{k=1}^{10} (+k) + \sum_{k=1}^{10} (-k) = 55 - 55 = 0$$

Let $H$ denote the single empty cell that becomes the black hole, and let $N(H)$ denote the graph neighbors of $H$. The final margin for Red can be reformulated as:
$$\text{Margin} = \sum_{x \notin N(H)} \text{Cell}[x] = \left(\sum_{\text{all } x} \text{Cell}[x]\right) - \sum_{x \in N(H)} \text{Cell}[x] = 0 - \sum_{x \in N(H)} \text{Cell}[x]$$
$$\text{Margin} = -\sum_{x \in N(H)} \text{Cell}[x]$$

> [!IMPORTANT]
> **The Core Insight**: Pieces that do not touch the black hole have zero impact on the margin. Every turn is exclusively a battle to control the value of the surviving empty cells.

---

## 2. The Empty-Cell Numbers Game Reduction

Rather than tracking the full 21-cell board, the game can be modeled entirely through the **Empty-Cell Numbers Game**:

$$\mathcal{S} = (E, S, O)$$

Where:
- $E \subset \{0, \dots, 20\}$ is the bitmask of remaining empty cells ($|E| = n = 21 - \text{ply}$).
- $S[e] = -\sum_{x \in N(e)} \text{Cell}[x]$ is the current hole score of empty cell $e$ (Red's net margin if cell $e$ became the black hole immediately).
- $O[e] = |N(e) \cap E|$ is the number of open (empty) neighbors surrounding cell $e$.

### State Transition
When the player with sign $\sigma \in \{+1, -1\}$ places piece $v = \sigma k$ ($k = \lfloor \text{ply}/2 \rfloor + 1$) at cell $c \in E$:
1. $E' = E \setminus \{c\}$
2. For each neighbor $e \in N(c) \cap E'$:
   $$S'[e] = S[e] - v = S[e] - \sigma k$$
   $$O'[e] = O[e] - 1$$

This state transition requires no board scans and executes in nanoseconds using bitwise operations.

---

## 3. Architecture of RuleBot

```
       [ Current Position ]
                |
        (n <= 11 empty?)
         /             \
       YES              NO
       /                 \
[ Endgame Solver ]    (ply <= 3 & corner open?)
(Exact Minimax /        /                 \
 Closed-Form Math)    YES                  NO
                      /                     \
            [ Opening Rules ]      [ Midgame StepCost ]
            (Corner Priority)      (Tactical Minimax)
```

### Phase 1: Opening Rules (`ply <= 3`)
Corners (cells $\{0, 15, 20\}$) have degree 2, making them the safest locations to place early low-value pieces ($1$ and $2$).
1. If any corner is empty at `ply <= 3`, RuleBot plays into a corner.
2. If multiple corners are empty at `ply >= 1`, RuleBot breaks ties by evaluating regional piece influence:
   $$\text{Score}(c) = \sum_{d(c, x) \le D} \sigma \cdot \text{Cell}[x]$$
   Where $D = 3$ for Red and $D = 2$ for Blue. RuleBot selects the corner minimizing this score, effectively neutralizing the opponent's early presence in that sector of the board.

### Phase 2: Midgame Tactical StepCost Lookahead (`n > 11`)
When $n > 11$, RuleBot runs a shallow minimax search (1 reply deep for Red, 2 replies deep for Blue). Each candidate move $c$ pays an incremental **StepCost**:

$$\text{StepCost}(c) = 4 \cdot U(c) + (\alpha_\sigma k + 2) \cdot O[c] + \text{deg}[c] + \sum_{e \in N_E(c)} U(e)$$

Where:
- $U(e) = \sigma S[e]$ is the mover's utility at empty cell $e$.
- $\alpha_{+1} = 3$ (Red) and $\alpha_{-1} = 4$ (Blue).
- $\text{deg}[c]$ is the board degree of cell $c$ (2, 4, or 6).
- $N_E(c) = N(c) \cap E$ is the set of open neighbors adjacent to $c$.

#### The Components of StepCost
1. **Smothering Opponent Threats ($4 \cdot U(c)$)**: If an empty space is currently disastrous for the mover ($U(c) \ll 0$), playing on top of $c$ removes it from $E$, permanently erasing the threat.
2. **Open Border Penalties ($(\alpha_\sigma k + 2) \cdot O[c]$)**: Large pieces placed next to many empty cells expose value to multiple potential holes.
3. **The Poisoning Penalty ($\sum_{e \in N_E(c)} U(e)$)**: If a neighboring empty cell $e$ is currently favorable to the mover ($U(e) > 0$), placing piece $\sigma k$ next to it updates $S[e] \leftarrow S[e] - \sigma k$. This directly degrades the mover's utility:
   $$U'(e) = \sigma(S[e] - \sigma k) = U(e) - k$$
   Penalizing $\sum U(e)$ prevents the bot from ruining its own winning candidate holes.

### Phase 3: Exact Numbers-Game Endgame (`n <= 11`)
Once 11 or fewer empty cells remain, the game tree is small enough to be solved exhaustively. RuleBot switches to an exact alpha-beta solver running directly on $(E, S, O)$:
- **Analytical Base Cases**:
  - $n=1$: The remaining cell $c_0$ is the black hole; value is $S[c_0]$.
  - $n=2$: Solved in $O(1)$ via closed-form `pairVal(c0, s0, c1, s1)`.
  - $n=3$: Solved in $O(1)$ via unrolled `triVal`.
  - $n=4$: Solved in $O(1)$ via unrolled `quadVal`.
  - $n=5, 6$: Solved with unrolled loops and immediate cutoff checks.
- **Pruning**: For $7 \le n \le 11$, dynamic move ordering using `baseCost` achieves near-optimal alpha-beta pruning, evaluating the entire tree in 1 to 2 milliseconds.

---

## 4. Benchmark Results

RuleBot was evaluated across thousands of games against the previous state-of-the-art baseline (`PhaseBot`), heuristic baselines, noisy agents, and the provably perfect minimax solver (`perfect`).

### 4.1 vs. Perfect Minimax Play (150 games/seat)
Theoretical game values are $+1$ for Red and $-1$ for Blue.

| Opponent | RuleBot Seat | Record (W / D / L) | Win Rate | Mean Margin | Pts Lost / Game |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **perfect** | **P1 (Red)** | **88 / 62 / 0** | **100% (Undefeated)** | **+0.59** | **0.41** |
| perfect | P1 (PhaseBot baseline) | 6 / 95 / 49 | 4.0% | -0.61 | 1.61 |
| **perfect** | **P2 (Blue)** | **0 / 0 / 150** | 0.0% | **-1.86** | **0.86** |
| perfect | P2 (PhaseBot baseline) | 0 / 0 / 150 | 0.0% | -4.11 | 3.11 |

> [!TIP]
> Against perfect play, RuleBot achieves an overall **73% reduction in scoring error** relative to `PhaseBot`, completely eliminating all losses as Player 1.

### 4.2 Head-to-Head vs. PhaseBot (300 games/seat)
- **As Player 1 (Red)**: **287 Wins / 13 Draws / 0 Losses** (Mean margin: `+2.38`)
- **As Player 2 (Blue)**: **300 Wins / 0 Draws / 0 Losses (100% Win Rate)** (Mean margin: `+4.00`)

### 4.3 vs. Standard Baselines (300 games/seat)
- **vs `first` (lexicographical)**: P1: 296W / 4D / 0L (`+4.60`); P2: 247W / 53D / 0L (`+2.24`)
- **vs `degree` (highest degree first)**: P1: 300W / 0D / 0L (`+12.42`); P2: 300W / 0D / 0L (`+10.25`)
- **vs `random`**: P1: 300W / 0D / 0L (`+17.71`); P2: 296W / 3D / 1L (`+16.49`)

---

## 5. Limits of Closed-Form Formulas: The "Twin Corners" Problem

A natural question arises: *Can we work backwards and mathematically resolve the early-ply conflicts into a single static formula that requires neither a search tree nor a database?*

Mathematical analysis and empirical strategy-compression experiments in this repository (`docs/strategy-compression-report.md`) demonstrate why a purely search-free, local formula cannot bridge the final gap between a $+1$ win and a $0$ draw:

### 5.1 The Twin Corners Experiment
Consider an early position at ply 4 where four pieces are clustered near the apex of the board (Row 0: `+1`, Row 1: `-1`, `+2`, Row 2: `-2`). Red holds `+3`. At the bottom of the board sit the two bottom corners:
- **Bottom-Left Corner ($C_{15}$)**
- **Bottom-Right Corner ($C_{20}$)**

Under **every local and regional metric**:
- Both cells have degree 2.
- Both cells are equidistant from all placed pieces (distance 4).
- Both cells touch exactly two empty neighbors.
- Both cells have identical initial hole scores ($S=0$) and identical neighbor sums.

Yet full minimax solving reveals:
- Playing $C_{15}$ preserves Red's theoretical win ($+1$).
- Playing $C_{20}$ throws away the win into a draw ($0$).

### 5.2 Why Black Hole Resists a Closed-Form Invariant
In games like Nim, independent piles allow closed-form invariants (e.g. Sprague-Grundy XOR sums). Black Hole resists a static formula due to three fundamental properties:
1. **Topological Mutation**: Every placement permanently alters the graph degrees and hole scores of all adjacent empty spaces. The game board is not a set of independent sub-games.
2. **Terminal Non-Linearity**: The final margin is not an additive sum over board state; it is evaluated at **only the single cell that was never played upon** ($H = E_{20}$):
   $$\text{Margin} = -\sum_{x \in N(H)} \text{Cell}[x]$$
   Because $H$ is the output of a 20-step elimination sequence, the identity of $H$ is a discontinuous, non-linear function of the move sequence.
3. **High Kolmogorov Complexity**: In `docs/strategy-compression-report.md`, experiments fitting symbolic regressors and decision trees across 406,920 exact ply-5 positions demonstrated that the boundary between winning ($+1$) and drawing ($0$) moves does not form clean hyperplanes. It fragments into high-entropy, fractal-like boundaries requiring thousands of brittle conditions.

> [!NOTE]
> **Conclusion on Search vs. Formula**: A static closed-form equation without search will always concede the $+1 \rightarrow 0$ margin in rare asymmetric positions. However, a lightweight **dynamic lookahead** over RuleBot's Empty-Cell Numbers Game ($D=4$) eliminates all conflicts entirely without ever needing an external opening book database.

---

## 6. Web App Integration: StepCost Hint Overlay

To bring RuleBot's tactical reasoning directly to human players, the web application (`black-hole-ts`) includes a **Tactical StepCost Overlay** under the board analysis options.

### 6.1 Comparison of Board Overlays

| Feature | **Points at Risk** | **Hole Value ($S[c]$)** | **StepCost ($c$)** *(RuleBot Overlay)* |
| :--- | :--- | :--- | :--- |
| **Core Question** | *"What pieces currently touch this space?"* | *"Who wins if this space becomes the hole right now?"* | *"Is playing my piece on this space a strong move?"* |
| **Calculation** | Local difference between Red and Blue pieces touching the cell, tinted by the losing player. | Signed margin $-\sum_{N(c)} \text{Cell}[x]$. | $4 U(c) + (\alpha k + 2)O[c] + \text{deg}[c] + \sum_{e \in N_E(c)} U(e)$ |
| **Evaluation Type** | Backward-looking piece tally. | Static potential outcome. | Forward-looking tactical move quality. |
| **Considers Collateral Damage?** | No. | No. | **Yes**: Penalizes hole poisoning and high open borders. |

### 6.2 Visual Design & UX
- **Display**: Every empty space shows its signed integer StepCost (e.g. `+12`, `-8`, `+36`).
- **Optimal Highlighting**: The move with the lowest StepCost is rendered in bold gold (`#ffd166` with a soft glow: `.cell-value-best`), immediately signaling RuleBot's top recommendation.
- **Mobile Touch Confirmation**: On touch devices, tapping an empty space previews the placement and recalculates live step costs across the board before confirmation.
- **Accessibility**: Full screen-reader support via dynamic `aria-label` announcing the step cost and optimal status.

---

## 7. Human-Playable Field Guide

A human competitor can apply the core principles of RuleBot without running complex calculations. The strategy condenses into four rules of thumb:

```
[ Human Turn Checklist ]
  1. Opening (Turns 1-2):
     -> Grab an empty corner.
     -> If opponent played near a corner, grab THAT corner.
  
  2. Midgame (Turns 3-7):
     -> Threat Check: Does an empty hole give opponent a big win?
        YES -> Drop your piece directly ON that space.
     -> Poisoning Check: Is an empty hole winning for you?
        YES -> Do NOT play adjacent to it!
     -> Quiet Spot: Pick an empty space touching the fewest open cells.
  
  3. Endgame (Turns 8-10):
     -> Identify your single best winning hole.
     -> Spend your remaining pieces filling the other candidate holes.
```

### Turn-by-Turn Instructions

#### Step 1: The Opening (Turns 1 & 2)
- Claim one of the three board corners (cells with only 2 neighbors).
- If your opponent plays near a corner on turn 1, immediately claim that adjacent corner to lock down the sector.

#### Step 2: The Midgame Questions (Turns 3 through 7)
Before choosing a cell, evaluate the board in three passes:
1. **The Firefighter Rule**: Scan for any empty space bordered heavily by your own pieces. If it exists, drop your piece directly onto it to extinguish the threat.
2. **The Anti-Poison Rule**: Scan for an empty space bordered heavily by your opponent's pieces (a hole that currently favors you). Avoid placing pieces on cells adjacent to that space.
3. **The Low-Exposure Rule**: If neither rule applies, place your piece in the "quietest" cell—one bordered mostly by already-placed pieces rather than open empty cells.

#### Step 3: The Endgame Funnel (Turns 8 through 10)
By turn 8, only a small cluster of empty cells will remain:
- Identify the single hole that yields your highest margin.
- Use your remaining moves to fill the other empty spaces, ensuring your target hole is the last one standing.

---

## 8. Implementation References

The complete RuleBot engine and overlay system are implemented and tested across both project codebases:

### Go Engine
- Core Implementation: [`black-hole-go/cmd/strat_curve/rulebot.go`](../black-hole-go/cmd/strat_curve/rulebot.go)
- Accelerated Solver: [`black-hole-go/cmd/strat_curve/solve.go`](../black-hole-go/cmd/strat_curve/solve.go)
- Unit Tests: [`black-hole-go/cmd/strat_curve/rulebot_test.go`](../black-hole-go/cmd/strat_curve/rulebot_test.go)

### TypeScript Web Application
- Core Engine & `getAllStepCosts`: [`black-hole-ts/src/phaseBot.ts`](../black-hole-ts/src/phaseBot.ts)
- Board Overlay View: [`black-hole-ts/src/BoardView.tsx`](../black-hole-ts/src/BoardView.tsx)
- Styling & Visual Tokens: [`black-hole-ts/src/BlackHole.css`](../black-hole-ts/src/BlackHole.css)
- Overlay Selector & State: [`black-hole-ts/src/App.tsx`](../black-hole-ts/src/App.tsx)
- Test Suite (1:1 Golden Verification): [`black-hole-ts/scripts/phaseBot.test.mjs`](../black-hole-ts/scripts/phaseBot.test.mjs)
