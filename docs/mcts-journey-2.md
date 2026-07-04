# The ceiling that wasn't: auditing our own negative result

*A follow-up to [the MCTS journey](./mcts-journey.md), in which the most
interesting bug was in the measuring stick.*

The last post ended on a proud negative result: neither self-play nor a bigger
net could push the Singularity opponent past roughly **73% optimal / 14% flip**
in the deep opening, so that was "near the ceiling for a small reactive net
distilling this book." Confident, clean, wrong. This post is the audit: two
search bugs, one underpowered eval, two confounded experiments — and at the end,
a shipped net that plays **89% optimal at the same time budget where the old one
played 84%**, plus a corrected number for the "ceiling": at least **96.8%**.

The through-line: every number we publish now comes from a fixed, reproducible
protocol, and every claim of "better" from a paired test. It's remarkable how
much of the previous post evaporates under that standard.

## Bug one: the winner's curse at the root

After its simulations finish, MCTS has to commit to a move. We were picking the
child with the best **mean value**. Textbook AlphaZero picks the child with the
most **visits**, and the difference is not stylistic: mean-Q over a low-visit
child is a noisy estimate, and taking an argmax over noisy estimates
systematically selects positive noise. A child visited 12 times that got lucky
outranks a child visited 300 times that is actually better. This is the
winner's curse, and we had shipped it.

The fix is argmax-visits, with one refinement worth keeping: our search
propagates *proofs* (the MCTS-Solver trick — when the exact solver hands back a
subtree value, it's not an estimate). A proven child with a strictly better
exact value overrides the visit leader, and a proven root just plays the
proven-optimal move.

Same positions, same budget, selection rule A/B: 84.4% → 86.7% optimal, 8.9% →
5.6% flip. Uncapped, both rules improve monotonically with simulations (200 →
800 sims: 85.0 → 92.5% for the old rule, 87.5 → 95.0% for the new on the same
40 positions). That monotonicity matters because a comment in the app claimed
the *opposite* — that 200 sims beat 800, supposedly because extra search "adds
value-head noise." It never reproduced. Search is a policy-improvement operator
here, full stop; the inversion was an artifact of measuring under a broken time
cap. Which brings us to —

## Bug two: the time cap that didn't cap

The wall-clock cap was checked every 64 simulations. One simulation near the
K-frontier can include an ~85 ms exact solve, so 64 of them can cost seconds —
the "2 s" cap routinely ran 4–5 s per move. Every capped measurement we'd ever
taken, and every move the shipped opponent ever played, happened under this
accidentally-generous budget. The fix is a per-simulation check; the cap now
lands within one frontier solve of its target.

There's a nasty irony in fixing it: the app was quietly getting 4–5 s of search
while claiming 1.5 s, so making the cap honest made the shipped opponent
*weaker* overnight. The right response was to stop treating the budget as an
implementation detail and make it an explicit, measured knob (below).

## The eval we should have had from the start

The published 73.3/14.2 came from n=90 (30 positions per ply). At that size, a
"regression" of 6.7 points is four positions — coin-flip territory. Worse, the
73.3 figure turns out to match the *ply-6-only* row measured under the broken
cap, published as if it were the whole story.

The replacement protocol is boring on purpose: 200 positions per ply at plies
6–8, fixed seed, **uncapped** with fixed sims — so the result is a pure
function of the seed, reproducible on any machine — Wilson intervals on every
rate, and a per-position JSONL checked into the repo
(`black-hole-go/eval/gapnet_n600.jsonl`). "Better" is decided by joining two
runs on the position key and testing the discordant positions (McNemar), not by
eyeballing aggregate percentages.

First result: the *unchanged* net, measured honestly, scored **96.2% optimal /
1.8% flip** overall — 89.5% at ply 6, 99% at ply 7, and 100% at ply 8 with
every root proven by search. The "73% ceiling" was never a fact about the net.
It was a fact about the eval.

While we're correcting the record, the two "failed improvement" experiments
were confounded too:

- **Self-play** fine-tuned on self-play data *only* — no book data mixed in.
  Catastrophic forgetting predicts the observed regression all by itself,
  independent of the "no un-oracled middle" theory. (The theory may still be
  right! The experiment just can't tell you.)
- **Augmentation + wider net** changed two variables at once and compared
  *training* losses with no held-out split. The 66.7-vs-73.3 comparison
  underneath it was n=90.

The previous post drew tidy lessons from both. Consider them un-drawn.

## Measuring what actually ships

The n=600 protocol is uncapped, but the app is not: ~17 s/move native (~30 s in
WASM, which runs 1.7–2.3× slower) is not a browser experience. So the same
protocol, time-capped, tells us what users actually get — and it reframed
everything:

| budget (native ≈ ½ browser) | optimal% | flip% |
|---|---|---|
| ~1.5 s browser (old shipped default) | 77.5% | 11.2% |
| ~5 s browser (shipped now) | 84.0% | 8.2% |
| uncapped | 96.2% | 1.8% |

Two conclusions fell out. First, the app couldn't even *express* a time budget
— the option stopped at the worker boundary and the WASM-side 1500 ms default
always won — so "Singularity" now ships an explicit 5-second thinking budget
(`sims: 2000, k: 12, maxMillis: 5000`; sims high enough not to truncate the
cheap opening, wall-clock as the real knob). Second, the 12-point gap between
capped and uncapped is the actual frontier: the net's raw policy at plies 6–7
needs many expensive frontier-solve simulations to correct, and the cap cuts
them off. Better priors would need fewer sims. Which is a training-data
problem.

## The gap was affordable after all

The first post waved off labeling the gap plies: "millions of solves." That's
true if you enumerate. But the opponent doesn't need the whole gap labeled — it
needs the slice it actually visits. Sample positions **on-policy** (truncated
net-MCTS self-play with Dirichlet noise and temperature), dedupe by canonical
hash, and label each sampled position exactly, all legal children, full-window
solves — the same record format as the book.

Measured cost (`cmd/gap_label`): ~48 s per ply-6 position, ~9.3 s at ply 7,
~1.9 s at ply 8, flat in n — the transposition table doesn't amortize across
distinct positions, and at these plies the dedupe rate is 0%: the on-policy
distribution alone is that wide. So 20k positions per ply is ~330 vCPU-hours —
about **2%** of what the ply-5 book cost (~16,000 vCPU-hours). An overnight run
on one dev box produced 17k labels (2k/5k/10k across plies 6/7/8).

Training is one supervised run on **book + gap labels together** — not
fine-tuning on the new data, which is precisely the catastrophic-forgetting
mistake the self-play attempt made. The trainer grew `--extra` flags for
exactly this; production weights stay untouched until a candidate earns
promotion.

## The result

Three pre-registered gates, all paired on the same seed-7 positions:

1. **Deployed budget (capped 2500 ms native ≈ 5 s browser):** 89.0% optimal /
   6.2% flip vs 84.0% / 8.2%. Discordant positions 52–22 in the candidate's
   favor, **p = 0.0006**. This is the gate that matters, and it's decisive.
2. **Uncapped:** 96.8% vs 96.2% — not significant (12–8, p = 0.50). No
   regression; ply 6 trends up (92.0% vs 89.5%).
3. **Opening (plies 0–5, search on top, same cap):** 82.0% optimal / 10.0% flip
   vs 79.0% / 11.7% on 300 paired book positions. The *raw* prior's top-1
   accuracy dips a fraction of a point — the price of mixing in off-book data —
   and search buys it back with interest.

The gap-distilled net is now the embedded production net. The mechanism behind
gate 1 is exactly the one predicted above: stronger priors at plies 6–7 waste
fewer of their budgeted simulations correcting the policy, so a fixed time
budget simply buys more. Distillation didn't just move the ceiling — it made
the *cheap seats* better.

## Corrections to the previous post

Owed explicitly:

- **"~73% / 14% is near the ceiling"** — withdrawn. The honest number for the
  same net was 96.2% uncapped; the shipped net now measures 96.8% uncapped and
  89.0% at the deployed budget. The old figure was one ply, n=30, under a
  broken cap.
- **"We sprinkle Dirichlet noise on the root and use a little move-selection
  temperature so it isn't perfectly deterministic"** — not in production.
  The app's play path sets neither; net-guided play was and is deterministic
  given the seed. (Noise and temperature exist in the *training-data*
  generators, where they belong.)
- **"Shipping perfect play means shipping the book — megabytes of it"** — the
  app already lazy-fetches 6-row book shards for the Nightmare opponent. The
  real constraint was never "can't ship the book"; it was that no one had
  wired the pieces together.
- **The self-play and wider-net lessons** — confounded as described above. The
  underlying hypotheses remain open, not refuted and not confirmed.

## The takeaway, revised

The first post's moral was "when you have an oracle, use it." Still true — the
gap labels are the oracle being used one more time, on the region we'd written
off as unaffordable. But the working moral of this round is drier:

**A negative result is a claim about your measurement, not just your method.**
Ninety positions, a time cap that didn't cap, a selection rule with a built-in
optimism bias, experiments that changed two things at once — any one of these
is survivable; together they manufactured a ceiling out of thin air. The fixes
were not clever. A fixed seed, six hundred positions, confidence intervals, a
paired test, and the discipline of measuring at the budget you actually ship.
Everything else in this post followed from that.
