# Teaching a Black Hole bot to think ahead (without shipping the book)

*A guest post on the MCTS detour that finally beat our reflex-agent opponents.*

> **Editor's note (2026-07):** several claims below did not survive a later
> audit — including the "73% ceiling," the production noise/temperature
> description, and the cost estimate for labeling the gap. See the follow-up,
> [The ceiling that wasn't](./mcts-journey-2.md), for what changed and why.

If you've been following this project, you know two things already: you know how
Black Hole works — twenty ascending placements, the last empty cell becomes the
hole, and the sign of the pieces it swallows decides the game — and you know we
can *solve* it. The exact minimax solver, with its lockless atomic transposition
table, chews through the endgame; from the true start, perfect play is a P1 win
by a margin of one. We even have an opening book for the first several plies.

So here's the awkward question that kicked this whole thing off: **if we can
solve the game, why is the in-app opponent not very good?**

## The reflex-agent problem

The answer is that the *solver* isn't what ships to your browser. Shipping
perfect play means shipping the book — megabytes of it — plus enough solver
reach to cover the middlegame, which you can't do interactively for the deep
positions. So the app has historically leaned on a trained network to
*approximate* good play in one forward pass.

For a long time that network was our MaskablePPO self-play agent, and it was…
fine. Beatable-fine. Occasionally-embarrassing-fine. It's worth being honest
about *why*, because the reasons are the whole motivation for what came next:

- **No lookahead at play time.** A PPO policy is a reflex: board in, move out.
  Black Hole is sharp — a single misplacement flips the result by the entire
  winning margin, which is often just ±1. A reflex agent has no mechanism to
  notice "this looks fine but loses in four."
- **A brutal credit-assignment problem.** The only real reward lands at ply 20,
  the horizon is long, and the margin is tiny, so the learning signal is low-SNR.
  The forced-ascending rule and the *emergent* hole location make the value
  surface extremely non-smooth: tiny policy changes cause discrete outcome flips.
  Gradient RL hates that.
- **It's chasing a moving target and re-deriving known facts.** Self-play PPO
  optimizes against an opponent that keeps changing, and — this is the real
  indictment — it learns the game *from reward, from scratch,* while we are
  sitting on an **exact oracle**. We already know the perfect-play score of every
  move in the booked region. Rediscovering that by policy gradient is doing it
  the hard way.

That last point reframed the problem entirely. The question stopped being "how do
we train a better policy?" and became "**how do we let the network use the search
and the oracle we already have?**"

## AlphaZero-lite: search at play time, distillation at train time

The design that falls out of that reframing is textbook AlphaZero, shrunk to fit:

**Train time — distill the oracle, don't rediscover it.** We trained a tiny
two-headed CNN (~55k parameters, 23 planes of 6×6) *supervised* on the exact
book. The policy target is a softmax over the mover-perspective move scores —
mass concentrated on the optimal moves, a little kept on near-optimal ones. The
value target is the exact margin, normalized into tanh range (`margin/8`,
clipped). No RL, no reward-chasing: the book already contains the answers, so we
just teach the net to imitate them.

**Play time — search improves the policy.** At runtime the net drives a PUCT
search. This is the piece PPO never had: MCTS is a *policy-improvement operator*.
The root visit distribution π ∝ N(a) is systematically better than the raw net
priors it started from, because search gets to actually try lines and back up
their values. And we keep the oracle in the loop: below a threshold of K empties,
the search stops trusting the net and **hands off to the exact solver** for the
leaves. Reflex where it's cheap, proof where it's decidable. We sprinkle
Dirichlet noise on the root and use a little move-selection temperature so it
isn't perfectly deterministic.

**The engineering constraint that shaped everything: no new runtime, no book.**
We did *not* want to ship `onnxruntime-web` (3.4 MB gzipped) just to run a
55k-param net, and we did not want to ship the book. So the net weights go out as
a 214 KB binary blob embedded directly in the *existing* solver WASM, evaluated
by a **hand-written Go forward pass** — three conv layers, two 1×1 heads, that's
the whole thing. A golden-output parity test pins the Go forward pass to PyTorch
within 2e-3 so the two implementations can't silently drift.

**Did it work?** Yes, clearly. Measured over a fixed suite, the net-guided search
plays the optimal move **73.3%** of the time with a **14.2%** blunder
(result-flip) rate. The old rollout-MCTS baseline was **47.5% / 25%**. Roughly
double the optimal-play rate, roughly half the blunders — and it ships as a fifth
of a megabyte with no new runtime. This is now the "Singularity" opponent in the
app.

## The part where we couldn't do better — and why that's the interesting result

Naturally, once it worked, we tried to push it. Both attempts *failed*, and the
failures taught us more than the success did.

**Attempt 1: self-play.** Classic AlphaZero loop — generate games with the
current net, retrain on the visit distributions, repeat. One iteration made it
**worse in both the opening and the endgame gap.** The diagnosis is specific to
*this* game: we have exact oracles at *both* ends — the book near the root, the
solver near the leaves — and in a 21-cell game those two frontiers nearly touch.
There's no un-oracled middle for self-play to illuminate. So all it did was inject
*noisy* value targets on top of positions we already knew *exactly*, and that
noise clobbered good knowledge. Over-exploration made the game outcomes `z` even
noisier.

**Attempt 2: more data, bigger net.** We added 6-fold symmetry augmentation and
widened the net (64/128). It played **worse** — 66.7% vs 73.3% — *despite* a
marginally lower training loss (0.0025 vs 0.0026). Two lessons in one result: the
net was never data-limited (432k exact positions against 55k parameters is an 8:1
ratio; augmentation helps when data is *scarce*), and the wider net is ~2× slower
per evaluation, so under a fixed play-time budget it simply runs fewer sims. And
that train-loss-versus-play-quality inversion is a clean reminder that supervised
loss is a *proxy*, not the thing you actually care about.

Before you ask: yes, we checked whether the augmentation was a bug. We proved in
the Go solver, across dozens of positions, that the six triangle symmetries are
*true game automorphisms* — the exact value is invariant under them. The
regression is real, not a broken invariance.

So the honest conclusion is a **negative result**, and a useful one: roughly
**73% optimal / 14% flip in the deep opening appears to be near the ceiling** for
a small reactive net distilling this book. Neither self-play nor a bigger net
beat it. The opening is genuinely flat and hard (it's why solving it cost real
money), the endgame is already exact, and the little net is already an efficient
compression of the book. There was no free lunch to find, and finding *that* out
cleanly is worth something.

## The takeaway

The arc here is really one idea stated three ways: **when you have an oracle, use
it.** PPO was mediocre because it threw the oracle away and learned from reward.
The net-MCTS opponent is good because it *distills* the oracle and then *searches*
on top of it. And self-play failed because, in a game this small, the oracle
already covers everything worth knowing — there was nothing left for
reward-driven exploration to add.

Which raises the obvious sequel: what happens on a board big enough that the two
oracles *don't* touch? That's where self-play would finally have room to
breathe — but that's a post for another day.
