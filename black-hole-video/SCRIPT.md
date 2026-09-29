# Black Hole: The Game That Wins by One

> Generated from `src/script.js` by `npm run script` — edit the source, not this file.

1837 words · 11:05 runtime with the current narration.

Recording your own voice: save each line as `audio/voice/<scene>-<nn>.wav` (the ids below), then
`npm run narrate && npm run render`. Timing re-flows around the new durations automatically.

## 1. Cold open — 0:00

| id | narration | on screen |
|---|---|---|
| `cold_open-00` | This is a game you have almost certainly never played. | *Deep space. A faint triangle of twenty-one circles fades in.* |
| `cold_open-01` | Twenty-one circles. Two players. Twenty moves. It fits on the back of a napkin. | *A real, perfectly played game plays out at speed: blue and orange pieces drop in.* |
| `cold_open-02` | We pointed thousands of computers at it, and we got an answer. | *The last empty cell collapses into a black hole and swallows its neighbors.* |
| `cold_open-03` | The first player wins, by exactly one point. From every single opening move. | *A huge gold "+1".* |
| `cold_open-04` | And here is the strange part. Nobody, not a person and not a program, can explain why. | *The +1 flickers; question marks drift across the board.* |
| `cold_open-05` | This is Black Hole. | *Title card.* |

## 2. The rules — 0:30

| id | narration | on screen |
|---|---|---|
| `rules-00` | Here is how it works. The board is a triangle of twenty-one cells. | *Board builds row by row: 1, 2, 3, 4, 5, 6.* |
| `rules-01` | One player is blue, the other is orange. Each gets ten pieces, numbered one through ten. | *Two racks of pieces, 1–10, slide in on either side.* |
| `rules-02` | You take turns, and there is one strict rule: you must play your pieces in order. Blue places a one, then orange places a one. Then blue's two, orange's two, all the way up to ten. | *Pieces leave the racks in order: +1, −1, +2, −2 … onto the board (the real perfect game).* |
| `rules-03` | A piece can go on any empty cell. That is the only decision you ever make: where. | *Game continues. Caption: "Your only decision: where."* |
| `rules-04` | Twenty pieces, twenty-one cells. So when the game ends, exactly one cell is left empty. | *Final piece lands. One empty cell remains, pulsing.* |
| `rules-05` | That cell becomes the black hole. | *The empty cell ignites into a black hole.* |
| `rules-06` | Every piece touching the black hole gets sucked in. And pieces that get swallowed count against their owner. | *The four neighbors glow, then spiral into the hole.* |
| `rules-07` | Add up what each player lost. Whoever lost less, wins. | *Tally: Blue lost 10 + 1 = 11, Orange lost 10 + 2 = 12. Blue wins by 1.* |

## 3. Why it is hard — 1:19

| id | narration | on screen |
|---|---|---|
| `tension-00` | It sounds simple. It is not. | *Empty board, slowly rotating glow.* |
| `tension-01` | Nobody chooses where the black hole goes. It is simply wherever nobody played. It emerges. | *Ghost holes flicker at random cells — it could be anywhere.* |
| `tension-02` | And location matters. A corner touches only two neighbors. An edge cell touches four. A cell in the middle touches six. | *Cells light up with their neighbor counts 2 / 4 / 6, with spokes to neighbors.* |
| `tension-03` | Meanwhile your pieces keep getting bigger. By the end, you are placing nines and tens, and every placement is a bet on where the hole will open up. | *A late-game board; a glowing 9 hops between empty cells, deciding.* |
| `tension-04` | There is exactly one kind of safety. Once every neighbor of a piece is filled, it can never touch the hole. It is locked in. | *A piece gets surrounded; a lock ring snaps closed around it.* |
| `tension-05` | So the endgame becomes a knife fight over the last few empty cells. | *Perfect game at ply 17: orange has four choices. Three lose by 19 or 20. One loses by 1.* |
| `tension-06` | On the very last move, the last player is really choosing where the black hole goes. One cell costs them eight points. The one next to it, just one. | *Final move: two empty cells labeled "−8" and "−1".* |

## 4. How big is the game? — 2:06

| id | narration | on screen |
|---|---|---|
| `size-00` | So here is the question that started all of this. If both players play perfectly, who wins? | *A single glowing question mark over the empty board.* |
| `size-01` | To answer that for certain, a computer has to account for every possible game. | *A game tree starts to fan out from the root.* |
| `size-02` | The first move has twenty-one choices. The next has twenty. Then nineteen. Multiply it all out, and there are about fifty-one quintillion ways a game can go. | *Counter: 21 × 20 × 19 × … = 51,090,942,171,709,440,000.* |
| `size-03` | If you checked a billion games every second, you would finish in about sixteen hundred years. | *A clock spins; years tick up to ~1,600.* |
| `size-04` | So you cannot just try everything. You have to be clever. Here are three tricks. | *Three cards: Minimax · Transpositions · Symmetry.* |

## 5. Trick 1: minimax — 2:39

| id | narration | on screen |
|---|---|---|
| `minimax-00` | Trick one is called minimax. | *Card 1 expands.* |
| `minimax-01` | Picture the game as a tree. Every branch is a move. At the very bottom, every leaf is a finished game with a final score. | *A small game tree; leaves show scores.* |
| `minimax-02` | Now work backwards. On blue's turn, blue picks the branch with the highest score. On orange's turn, orange picks the lowest. | *Values bubble up level by level: blue levels take max, orange levels take min.* |
| `minimax-03` | Do that all the way up, and you know the true value of the starting position, assuming both sides play perfectly. | *The root lights up with its value.* |
| `minimax-04` | There is a shortcut called alpha-beta pruning. Once you have found a good move, and a new branch is clearly worse, you can stop exploring it. You never need to know exactly how bad a bad move is. | *Branches get cut and fade out — most of the tree is never visited.* |

## 6. Trick 2: transposition tables — 3:16

| id | narration | on screen |
|---|---|---|
| `transposition-00` | Trick two is a transposition table. Fancy name, simple idea: never solve the same thing twice. | *Card 2 expands.* |
| `transposition-01` | In chess, you can reach the same position through different move orders. In Black Hole, you mostly cannot: the number on each piece records exactly when it was played, so every position has just one history. | *A board with pieces; each number ticks to show its turn. One history, one position.* |
| `transposition-02` | But look closer. A locked-in piece can never be swallowed, so for the rest of the game it no longer matters whether it was a three or a seven. All that matters is the points it has banked. | *Two boards, identical except two locked blue pieces are swapped. Lock rings; numbers drain into a "banked" counter.* |
| `transposition-03` | So these two positions will play out exactly the same way. The solver treats them as one, and keeps a giant notebook of every position it has already solved, checking the notebook before doing any work. | *The two boards slide together and merge; the result drops into a glowing table of entries.* |
| `transposition-04` | To look things up fast, each position gets a fingerprint. Every piece on every cell has its own random code, and you mix them all together. Same position, same fingerprint. | *Each piece emits a hex code; codes combine into one 64-bit fingerprint.* |

## 7. Trick 3: symmetry — 4:10

| id | narration | on screen |
|---|---|---|
| `symmetry-00` | Trick three: symmetry. | *Card 3 expands.* |
| `symmetry-01` | A triangle can be rotated three ways, and flipped over. That gives six versions of every position that are really the same game. | *One position shown six ways around a circle, rotating and flipping.* |
| `symmetry-02` | The rules do not care which way the triangle faces, so all six have the same value, and we only ever store one of them. | *The six fold into one.* |
| `symmetry-03` | Six times less work, for free. | *"÷6".* |

## 8. The small board: a draw — 4:32

| id | narration | on screen |
|---|---|---|
| `small_board-00` | Armed with these tricks, we started small. A five-row board: fifteen cells, pieces one through seven. | *A 5-row board builds.* |
| `small_board-01` | A computer can solve that one completely. And the answer is: a draw. | *"DRAW" with value 0.* |
| `small_board-02` | Perfect play from both sides ends in a tie, and it does not matter where the first player starts. Every opening is a draw. | *Each of the 15 cells shows its opening value: 0, 0, 0 …* |
| `small_board-03` | Tidy. But not exactly a mystery. | *Board dims.* |

## 9. Solving the full board — 4:55

| id | narration | on screen |
|---|---|---|
| `big_solve-00` | The full six-row game is a different beast. | *The 6-row board returns, bigger and brighter.* |
| `big_solve-01` | Our solver could handle the end of the game on its own. Once there are about fifteen empty cells left, it can work out perfect play from there. | *A 20-ply timeline; the last 15 empties shade in as "exact solver".* |
| `big_solve-02` | The problem is the beginning. So we built an opening book: every position in the first five moves, with the exact value of every possible reply. | *The first plies shade in as "opening book".* |
| `big_solve-03` | Even after symmetry, that is four hundred thirty-two thousand positions. The deepest layer has over four hundred thousand, and each one is a monster search. A single position can take half a billion steps. | *Bars per ply: 1, 5, 73, 1,333, 23,940, 406,920. Node counter spins to 503,047,131.* |
| `big_solve-04` | So we chopped the work into ten thousand chunks and rented spare computers in the cloud: cheap machines that can be taken away at any moment. | *A grid of 10,173 tiles lights up as cloud workers finish them.* |
| `big_solve-05` | All told, roughly sixteen thousand CPU-hours. That is almost two years of one computer running nonstop. | *16,000 CPU-hours ≈ 1.8 years.* |

## 10. The answer — 5:44

| id | narration | on screen |
|---|---|---|
| `answer-00` | And then the answer came back. | *Silence. The board darkens.* |
| `answer-01` | Plus one. | *A gold "+1" slams in.* |
| `answer-02` | With perfect play, the first player wins by exactly one point. | *"First player wins by 1."* |
| `answer-03` | So what is the best first move? Here is the value of all twenty-one openings. | *The board reappears, all cells empty.* |
| `answer-04` | Plus one. Plus one. Plus one. Every single opening wins by exactly one. Corners, edges, center: it makes no difference. | *Each cell pops "+1" in turn.* |
| `answer-05` | And it is a razor's edge. Look at every position after five moves. Almost all are worth zero or one. There is one point of slack, and a single slip turns a win into a draw. | *Histogram of 406,920 ply-5 values: tall bars at 0 and +1.* |

## 11. Can a human learn it? — 6:21

| id | narration | on screen |
|---|---|---|
| `no_rule-00` | Which leads to the real question. If the first player always wins, what is the strategy? Can you write it down? | *A blank "strategy card".* |
| `no_rule-01` | Some games have a beautiful trick called a pairing strategy. Pair up the cells, and whenever your opponent plays in one, you answer in its partner. | *Cells get connected in pairs; a demo move and its answer.* |
| `no_rule-02` | We checked every possible way to pair up the cells. Not just mirror images. Every pairing. For all twenty-one openings, not one of them works. | *Pairings flash through rapidly; red ✗ over each.* |
| `no_rule-03` | So we tried rules of thumb. Play toward the middle. Stay near your own pieces. Do not leave a big piece exposed. | *Three rule cards.* |
| `no_rule-04` | Play toward the middle agrees with perfect play eighty-six percent of the time. Sounds great. Against a perfect opponent, it can lose by twenty-four points. | *Gauge 86.5% agree → worst case −24.* |
| `no_rule-05` | Then we had a computer learn a rulebook, a decision tree, with more and more rules. With ten thousand rules, it survives the opening, then throws away the win in more than a quarter of the positions that come next. | *Tree grows to 10,414 leaves; then 26.1% red.* |
| `no_rule-06` | Here is why. In this position, blue has seventeen legal moves. Sixteen of them throw away the win. Exactly one keeps it. | *Real position (P1 4, P2 0, P1 5, P2 1). 16 cells show 0; corner 15 glows +1.* |
| `no_rule-07` | And up close, that corner looks just like the opposite one. Both are corners, two neighbors each, nothing touching either. One keeps the win. The other only draws. A rule can only tell them apart by measuring the whole board, and even then, some positions stay impossible to separate. | *Corners 15 and 20 side by side with identical local readouts (corner · 2 neighbors · 0 touching): +1 vs 0.* |
| `no_rule-08` | The winning strategy does not compress into a rule. As far as we can tell, the only complete strategy guide for Black Hole is the whole opening book. | *The strategy card fills with 432,272 tiny entries.* |

## 12. Teaching a machine — 7:51

| id | narration | on screen |
|---|---|---|
| `learning-00` | So what about teaching a computer to play? Not memorizing, but learning. | *A neural-network sketch assembles.* |
| `learning-01` | Our first attempt used reinforcement learning. A neural network plays game after game against itself and slowly figures out which moves lead to wins. | *Self-play loop: net vs net, reward only at the end.* |
| `learning-02` | It got decent. But it played on reflex: look at the board, pick a move, no thinking ahead. In a game where one slip flips the result, reflexes are not enough. | *"Reflex" label; a lightning-fast move that blunders.* |
| `learning-03` | Then it clicked. We already had the answers. Why make the network rediscover them by trial and error? | *The opening book appears as a glowing "answer key".* |
| `learning-04` | So we trained a small network, about fifty-five thousand numbers, to imitate the opening book directly. It learns to guess good moves, and to guess who is winning. | *Board → layers → move heatmap + win gauge.* |
| `learning-05` | Then we let it think ahead. It uses Monte Carlo tree search, exploring the most promising moves more deeply. And once the game is down to twelve empty cells, it stops guessing and hands off to the exact solver. | *A search tree grows toward promising branches; below a line, nodes turn to solid gold ("exact").* |
| `learning-06` | The whole thing is about two hundred kilobytes, and it runs right in your web browser. | *214 KB badge; browser window.* |

## 13. The ceiling that wasn't — 8:50

| id | narration | on screen |
|---|---|---|
| `twist-00` | And then we made a mistake. A good one, as it turns out. | *Screen glitch.* |
| `twist-01` | We measured our new player, and it found the perfect move seventy-three percent of the time. We tried to improve it: more training, a bigger network. Nothing helped. So we wrote it up. Seventy-three percent is the ceiling. | *A bar rises to 73% and hits a ceiling line labeled "THE CEILING".* |
| `twist-02` | It was not. | *The ceiling cracks.* |
| `twist-03` | When we audited our own work, we found three problems. First, the search picked the move with the best average score, instead of the move it had explored the most. A move that got lucky a few times could beat one that was solid hundreds of times. | *Bug card 1: "winner's curse". Two moves: lucky (12 visits) vs solid (300 visits).* |
| `twist-04` | Second, the time limit was only checked every sixty-four steps, so two seconds was really four or five. | *Bug card 2: a stopwatch overshooting.* |
| `twist-05` | Third, we had only tested ninety positions. Too few to tell a real change from luck. | *Bug card 3: 90 dots vs 600 dots.* |
| `twist-06` | Measured properly, on six hundred positions, the very same network found the perfect move ninety-six percent of the time. The ceiling was never real. It came from how we were measuring. | *Bar jumps 73% → 96.2%. Ceiling shatters.* |
| `twist-07` | Then we labeled the positions just past the opening book with exact answers, and retrained. At the five-second budget you actually get in the app, perfect moves went from eighty-four to eighty-nine percent. | *Paired bars: 84.0% → 89.0% (p = 0.0006).* |
| `twist-08` | The lesson: when an experiment tells you something is impossible, check the ruler before you believe it. | *A ruler with a crooked tick.* |

## 14. Bigger boards — 10:07

| id | narration | on screen |
|---|---|---|
| `future-00` | So what is next? Bigger boards. | *The triangle grows.* |
| `future-01` | The solver's reach is measured in empty cells, not board size. It can always handle roughly the last fifteen. | *Timeline: a fixed 15-empty "exact" zone at the end.* |
| `future-02` | On our board, that reach almost touches the opening book. There is no unknown middle. But add more rows, or join two triangles into a diamond with two black holes, and a huge unexplored middle opens up. | *Book and solver zones meet; then the diamond board with two holes, and a wide "?" gap.* |
| `future-03` | Out there, a computer will have to learn by playing itself, with no answer key. We honestly do not know what it will find. | *Question marks drift through the gap.* |

## 15. Outro — 10:37

| id | narration | on screen |
|---|---|---|
| `outro-00` | Black Hole is simple enough to teach in a minute, and deep enough that its perfect strategy will not fit on a page. | *The board glows; a slow final replay.* |
| `outro-01` | You can play it right now in your browser. Try the endgame puzzles. Take on Nightmare, which plays from the opening book and the exact solver. Or face Singularity, the neural network. | *Mode cards: Puzzles · Nightmare · Singularity. URL.* |
| `outro-02` | Go first. You are supposed to win by one point. Now you just have to find it. | *Final title with a gold +1.* |

