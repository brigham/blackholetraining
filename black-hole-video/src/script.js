// The video script: single source of truth for narration, captions, scene
// timing and SCRIPT.md. Each scene's lines are spoken in order; a scene's
// renderer receives the start time of every line ("cues") so animation stays
// locked to the voice no matter who records it.
//
// Line notes (second element) describe what is ON SCREEN, in viewer terms.
// Every number here is sourced; see the `sources` comment on each scene.

export const TITLE = 'Black Hole: The Game That Wins by One';

export const SCENES = [
  {
    id: 'cold_open',
    title: 'Cold open',
    // sources: data/facts.json (root6); NEURAL_MCTS.md (~16,000 vCPU-hours ≈ 1.8 years)
    lines: [
      ['This is a game you have almost certainly never played.',
        'Deep space. A faint triangle of twenty-one circles fades in.'],
      ['Twenty-one circles. Two players. Twenty moves. It fits on the back of a napkin.',
        'A real, perfectly played game plays out at speed: blue and orange numbered pieces drop in.'],
      ['We threw sixteen thousand processor-hours at it, and got an answer.',
        'The last empty cell collapses into a black hole and swallows the pieces around it.'],
      ['The first player wins, by exactly one point. From every single opening move.',
        'A huge gold "+1".'],
      ['And here is the strange part. We cannot explain why. And we found no strategy simple enough for a person to learn.',
        'The +1 flickers; question marks drift across the screen.'],
      ['This is Black Hole.',
        'Title card.'],
    ],
  },
  {
    id: 'rules',
    title: 'The rules',
    // sources: black-hole-go/pkg/blackhole/board.go (Play, scoring), data/facts.json (perfectGame)
    lines: [
      ['Here is how it works. The board is a triangle of twenty-one cells.',
        'The board builds row by row: 1, 2, 3, 4, 5, 6 cells.'],
      ['One player is blue, and goes first. The other is orange. Each gets ten pieces, numbered one through ten.',
        'Two racks of pieces numbered 1–10 slide in: blue on the left, orange on the right.'],
      ['You take turns, and there is one strict rule: you must play your pieces in order.',
        'Pieces fly from the racks onto the board in order. A strip across the top shows the order: blue 1, orange 1, blue 2, orange 2 …'],
      ['A piece can go on any empty cell. That is the only decision you ever make: where.',
        'The game continues. Caption: "Your only decision: where."'],
      ['Twenty pieces, twenty-one cells. So when the game ends, exactly one cell is left empty.',
        'The last piece lands. One empty cell remains, pulsing.'],
      ['That cell becomes the black hole.',
        'The empty cell ignites into a black hole.'],
      ['Every piece touching the black hole gets sucked in, and its number counts as points lost for whoever owns it.',
        'The four pieces touching the hole glow red, then spiral into it.'],
      ['Add up what each player lost. Whoever lost less, wins.',
        'Tally: Blue lost 10 + 1 = 11. Orange lost 10 + 2 = 12. "Blue wins by 1."'],
    ],
  },
  {
    id: 'tension',
    title: 'Why it is hard',
    // sources: board.go neighbor degrees; data/facts.json perfectGame move 18 & 20 scores
    lines: [
      ['Here is what makes it tricky. Nobody picks the black hole\'s spot in advance. It is simply wherever nobody played.',
        'Ghost black holes flicker at random cells: it could end up anywhere.'],
      ['And location matters. A corner touches only two neighbors. An edge cell touches four. A cell in the middle is surrounded on all sides, touching six.',
        'Every cell shows its neighbor count: 2 in the corners, 4 on the edges, 6 in the middle, with spokes drawn to the neighbors.'],
      ['Meanwhile your pieces keep getting bigger. By the end, you are placing nines and tens, and every placement is a bet on where the hole will open up.',
        'A late-game board; a glowing 9 hops between the empty cells, deciding.'],
      ['There is exactly one kind of safety. Once every neighbor of a piece is filled, it can never touch the hole. It is locked in.',
        'A blue 5 has one empty neighbor. Blue fills it; a green ring snaps shut around the 5: "locked in: safe forever".'],
      ['So the endgame becomes a knife fight. Here, orange has four places to put its nine. Three of them hand blue a win by about twenty points. One lets blue win by just one.',
        'The real perfect game, late on. The four empty cells are labeled with blue\'s final margin, assuming perfect play afterwards: +20, +19, +19 in red, and +1 in green.'],
      ['And on the very last move, orange picks which of the last two cells to fill. That decides where the hole opens, and whose pieces it swallows. One choice lets blue win by eight. The other, by just one.',
        'Two empty cells, labeled with blue\'s final margin: +8 in red, +1 in green.'],
    ],
  },
  {
    id: 'size',
    title: 'How big is the game?',
    // sources: 21! = 51,090,942,171,709,440,000; 5.1e19 / 1e9 per s ≈ 1,620 years
    lines: [
      ['So here is the question that started all of this. If both players play perfectly, who wins?',
        'A single glowing question mark.'],
      ['To answer that for certain, a computer has to account for every possible game.',
        'A tree of possible games fans out from a single starting point.'],
      ['The first move has twenty-one choices. The next has twenty. Then nineteen. Multiply it all out, and there are about fifty-one quintillion ways a game can go.',
        'Counter: 21 × 20 × 19 × … = 51,090,942,171,709,440,000.'],
      ['Even if you could play out a billion complete games every second, far faster than any real computer, you would need about sixteen hundred years.',
        'A clock spins; years tick up to about 1,600.'],
      ['So you cannot just try everything. You need a method, and some serious shortcuts.',
        'Three cards: Minimax · Transposition tables · Symmetry.'],
    ],
  },
  {
    id: 'minimax',
    title: 'Trick 1: minimax',
    lines: [
      ['The method is called minimax.',
        'Label: "Trick 1 · Minimax".'],
      ['Picture the game as a tree. Every branch is a move. At the very bottom, every tip is a finished game with a final score.',
        'A small tree of moves; the bottom row shows final scores.'],
      ['Now work backwards. On blue\'s turn, blue picks the branch with the highest score. On orange\'s turn, orange picks the lowest.',
        'Values bubble up level by level: blue levels take the biggest number, orange levels the smallest.'],
      ['Do that all the way up, and you know the true value of the starting position, assuming both sides play perfectly.',
        'The top of the tree lights up gold with its value; the winning path glows.'],
      ['Done naively, that still means visiting every game. But there is a clever way to skip branches that cannot possibly change the answer. Here, it skips a quarter of the tree and still gets the same result.',
        'Branches get crossed out in red and fade: "skipped 3 of 12 tips, same answer".'],
    ],
  },
  {
    id: 'transposition',
    title: 'Trick 2: transposition tables',
    // sources: board.go Zobrist hashing (locked pieces hashed as a sentinel); minmax.go lockless TT
    lines: [
      ['Shortcut two is a transposition table. Fancy name, simple idea: never solve the same thing twice.',
        'Label: "Trick 2 · Transposition table". A notebook of solved positions fills in.'],
      ['In chess, you can reach the same position through different move orders, and a solver can reuse its work. In Black Hole, that almost never happens: the number on each piece records exactly when it was played, so the board tells you its whole history.',
        'A board fills up piece by piece. Caption: "each number = when it was played → one position, one history".'],
      ['But look closer. A locked-in piece can never be swallowed, so it can never cost its owner anything. For the rest of the game, it no longer matters whether it was a five or a six.',
        'Two boards side by side, identical except blue\'s locked 5 and 6 have swapped places. Green lock rings close; the locked numbers fade. Caption: "can never be swallowed → the number no longer matters".'],
      ['These two positions have different histories: blue played its five and six in opposite spots. But they will play out exactly the same way, so the solver treats them as one. Every match is a whole search it gets to skip.',
        'The two boards slide together and merge into one; then the notebook of solved positions appears.'],
    ],
  },
  {
    id: 'symmetry',
    title: 'Trick 3: symmetry',
    // sources: bary_coord.go symMaps (D3, 6 maps), symcheck_test.go
    lines: [
      ['Shortcut three: symmetry.',
        'Label: "Trick 3 · Symmetry". A board rotates a third of a turn.'],
      ['A triangle looks the same if you turn it a third of the way around, or two thirds. And it looks the same flipped over, three different ways. Counting the original, that makes six versions of every position that are really the same game.',
        'The same position shown six ways in a grid: original, rotated twice, flipped three ways.'],
      ['The rules do not care which way the triangle faces, so all six have the same value, and we only ever store one of them.',
        'The six fold into one: "store 1 of 6".'],
    ],
  },
  {
    id: 'small_board',
    title: 'The small board: a draw',
    // sources: black-hole-ts/public/smallgame_book.jsonl root: score 0, all 15 openings 0
    lines: [
      ['Armed with these tricks, we started small. A five-row board: fifteen cells, pieces one through seven.',
        'A smaller, 5-row board builds.'],
      ['A computer can solve that one completely. And the answer is: a draw.',
        '"DRAW".'],
      ['Perfect play from both sides ends in a tie, and it does not matter where the first player starts. Every opening is a draw.',
        'Each of the 15 cells shows 0: the result if blue opens there.'],
    ],
  },
  {
    id: 'big_solve',
    title: 'Solving the full board',
    // sources: opening-book counts (ply 5: 406,920); solve_v4 README (10,173 stateless tasks on Spot VMs);
    // NEURAL_MCTS.md (~16,000 vCPU-hours); black-hole-rust/PERFORMANCE_JOURNEY.md (503M nodes, ~5M nodes/s).
    lines: [
      ['Even so, the full six-row game is enormous.',
        'Caption: "6 rows · 21 cells · 20 moves".'],
      ['Our solver is great at the end of the game, but every extra empty cell multiplies the work.',
        'A row of 20 boxes, one per move. Moves 7 to 20 turn gold: "exact solver".'],
      ['So we attacked the beginning differently, with an opening book. We played out every possible first five moves, and solved each resulting position completely. With all those answers in hand, working backwards to the very first move is easy.',
        'The early moves turn blue: "opening book". Blue and gold now fill the whole row.'],
      ['Even after merging mirror images, that is over four hundred thousand positions, and each one takes the solver a minute or two.',
        'Bars for how many positions exist after 0, 1, 2, 3, 4, 5 moves, with mirror images merged: 1, 5, 73, 1,333, 23,940, 406,920. Then "one position ≈ 1–2 minutes".'],
      ['So we chopped the work into ten thousand chunks and ran them on rented cloud computers.',
        'A grid of 10,173 tiles lights up green as chunks finish.'],
      ['All told, about sixteen thousand processor-hours.',
        '"≈ 16,000 processor-hours".'],
    ],
  },
  {
    id: 'answer',
    title: 'The answer',
    // sources: data/facts.json root6 (all 21 = +1), ply5ValueDist
    lines: [
      ['And then the answer came back.',
        'The screen goes dark.'],
      ['Plus one.',
        'A gold "+1" slams in.'],
      ['With perfect play, the first player, blue, wins by exactly one point.',
        'Caption: "with perfect play, the first player wins by exactly one point".'],
      ['So what is the best first move? Here is the result of every one of the twenty-one openings.',
        'The empty board returns.'],
      ['Plus one. Plus one. Plus one. Every single opening wins by exactly one. Corners, edges, center: for the first move, it makes no difference. Why plus one, and not a draw like the small board? The computer proved it by checking everything. It cannot tell us why.',
        'Each cell pops a gold "+1" in turn.'],
      ['And it is a razor\'s edge. Look at every possible position after five moves, good moves and bad: nine out of ten are worth exactly zero or one. That means, with perfect play from there, a draw, or blue by one. A single point is all that separates winning from not winning, and one wrong move is enough to lose it.',
        'Bar chart of all 406,920 positions after five moves by their result with perfect play: two giant bars at 0 and +1, tiny bars elsewhere. "91% are worth exactly 0 or +1".'],
    ],
  },
  {
    id: 'patterns',
    title: 'Patterns in the noise',
    // sources: data/facts.json patterns (opening book, plies 0-4; counts over actual move
    // sequences where nobody has yet given up the +1). replies = orange's first reply from
    // openings 0/1/3/4/7; examples 0-4, 0-17, 4-11; onePatch 330/360; byOpening blue2Bad /
    // blue3Bad (corner 10.5% → 41.8%, middle cell 4: 51.8% → 46.7%).
    lines: [
      ['But while every opening is worth the same to blue, they are not the same for orange. Say blue opens in a corner. Every empty cell now shows what happens if orange replies there.',
        'Blue\'s 1 drops into the top corner. One by one, every empty cell shows blue\'s final margin if orange replies there: +1 on sixteen cells, then +2 in red on four.'],
      ['Sixteen replies keep the game at plus one. Four are mistakes that hand blue an extra point. And look where they are: a perfectly straight line across the board. Exactly the cells three steps away from blue\'s piece. No more, no fewer.',
        'A line is drawn through the four red cells. Caption: "every cell 3 steps from blue, and nothing else".'],
      ['Move blue\'s opening one cell along the edge, and orange has only one bad reply, also three steps away. From the middle of an edge, four bad replies: three of them three steps away, and one only two. And if blue opens anywhere in the middle, orange cannot go wrong at all.',
        'Four small boards side by side, each with its opening and orange\'s bad replies in red: corner 4 · beside a corner 1 · middle of an edge 4 · the middle 0.'],
      ['Now suppose orange replies well, and look at blue\'s second move. The cells that throw away the win and only draw are not scattered at random. Nine times out of ten, they huddle together in one patch.',
        'Corner opening, orange\'s 1 two rows below it. Five cells in the middle show 0, ringed as one patch; the rest show +1. "draws form one patch: 9 times in 10".'],
      ['After a corner opening, that patch stays small: on average, only one move in ten is a mistake. And if orange answers along the far edge, away from its corners, the patch disappears. All nineteen of blue\'s moves keep the win.',
        'Orange\'s 1 moves to the middle of the bottom edge. The patch dissolves: every empty cell shows +1. "19 of 19 keep the win".'],
      ['After a middle opening, the patch swells to cover about half the board. Here, blue has nineteen choices, and eighteen of them only draw. The one move that wins is a lonely corner.',
        'Blue opens in the middle, near the top; orange replies near the bottom-left. Eighteen cells show 0; the bottom-left corner glows gold +1.'],
      ['So here is some tempting advice: open in a corner. Orange gets four ways to go wrong, and you get room to breathe. That sounds like the start of a strategy.',
        'A note card: "Open in a corner?"'],
      ['It is not. Play one more move each, and the corner\'s head start is nearly gone. On blue\'s third move, forty-two percent of the choices throw away the win after a corner opening, and forty-seven percent after the middle one. The straight lines and tidy patches blur into noise, and every pattern we have tried to turn into a rule has fallen apart a move or two later.',
        'Bars for "share of blue\'s moves that give up the win". Blue\'s 2nd move: corner 10%, middle 52%. Blue\'s 3rd move: corner 42%, middle 47%. The note card gets a red ✗.'],
    ],
  },
  {
    id: 'no_rule',
    title: 'Can a human learn it?',
    // sources: docs/strategy-compression-report.md, strategy-compression-log.md (twin corners:
    // identical on all 32 local features; distance features separate them; 5 deeper cases survive);
    // data/facts.json twins. 19!! = 654,729,075 pairings of 20 cells.
    lines: [
      ['So we went looking for the real thing. If the first player always wins, what is the strategy? Can you write it down?',
        'A blank card titled "How to win as blue", cursor blinking.'],
      ['Some games have a beautiful trick called a pairing strategy. After blue\'s first move, twenty cells are left. Pair them up, and whenever orange places a piece in one cell, blue places its next piece in the partner cell. In some games, that alone guarantees you cannot lose, and you never have to think.',
        'Dotted lines pair up cells (here, mirror images). Orange plays; blue answers in the partner cell.'],
      ['There are over six hundred million ways to pair up twenty cells. We checked them. For all twenty-one opening moves, not one pairing keeps blue\'s win.',
        'Random pairings flash by rapidly under a big red ✗. "0 keep the win".'],
      ['So we tried rules of thumb. Play toward the middle. Stay near your own pieces. Do not leave a big piece exposed.',
        'Three rule cards.'],
      ['Play toward the middle picks a perfect move in eighty-six percent of early-game positions. Sounds great. But a perfect opponent steers the game into the other fourteen percent, again and again, and blue, starting from a won game, can end up losing by twenty-four points.',
        'A bar fills to 86.5%, then: "vs. a perfect opponent: loses by up to 24".'],
      ['Here is why. In this position, blue has seventeen legal moves. Sixteen of them throw away the win. Exactly one keeps it.',
        'A real early position: four pieces near the top, blue to play its 3. Sixteen empty cells show 0 (draw); the bottom-left corner glows gold +1.'],
      ['And up close, that corner looks just like the opposite one. Both are corners, both have two neighbors, and nothing sits next to either. They differ only in where they sit relative to those four pieces at the top, far away. One keeps the win. The other only draws.',
        'The bottom-left and bottom-right corners, side by side, with identical fact cards (corner cell · 2 neighbors · 0 pieces touching): WINS vs DRAWS.'],
      ['So that is the mystery from the start. The computer can prove blue wins by one, but the proof is not a reason. It is the whole opening book, plus a solver for the ending. As far as we can tell, nothing shorter will do.',
        'The "How to win as blue" card fills with tiny lines of data: "the whole opening book".'],
      ['But we would love to be proven wrong. The same hints you saw in this video are hidden in the app, for anyone who knows where to look. Maybe you will spot the pattern we missed.',
        'The card slides aside. A small board with hint values fades in, with a question mark: "spot the pattern we missed?"'],
    ],
  },
  {
    id: 'learning',
    title: 'Teaching a machine',
    // sources: docs/mcts-journey.md, black-hole-go/NEURAL_MCTS.md (55k params, 214 KB, K=12 for cost)
    lines: [
      ['The book plays perfectly, but it is a giant lookup table, over two hundred megabytes. So here is the same question, asked of a machine: can the strategy be squeezed into something small, that learns instead of looking things up?',
        'A neural network diagram assembles: board in, layers, two outputs.'],
      ['Our first attempt used reinforcement learning. A neural network plays game after game against itself and slowly figures out which moves lead to wins.',
        'Two boards playing each other. Caption: "reinforcement learning: play itself, learn from the final score".'],
      ['It was okay, but people could beat it. It played on reflex: look at the board, pick a move, no thinking ahead.',
        'Card: "REFLEX: see → move · no thinking ahead".'],
      ['Then it clicked. We already had the answers. Why make the network rediscover them by trial and error?',
        'A glowing card: "ANSWER KEY — the opening book".'],
      ['So we trained a small network to imitate the opening book directly. A neural network is basically a giant formula with adjustable knobs, fifty-five thousand of them here. Training turns the knobs until its guesses match the book: which moves are good, and who is winning.',
        'The network diagram again, labeled "≈ 55,000 knobs", with outputs "good moves?" (a heat map on a mini board) and "who\'s winning?" (a gauge).'],
      ['Then we let it think ahead, with a method called Monte Carlo tree search. It plays out moves in its head, spending more time on the ones that look promising. And once twelve cells are empty, it stops guessing and calls the exact solver, which at that size answers in a fraction of a second.',
        'A search tree grows, going deeper on promising branches. Below a dashed line, "12 empty cells left", the branches turn gold: "exact solver takes over".'],
      ['The network itself is about two hundred kilobytes, a thousand times smaller than the book, and runs in your browser.',
        'A browser window with a board; "214 KB".'],
    ],
  },
  {
    id: 'twist',
    title: 'The ceiling that wasn\'t',
    // sources: docs/mcts-journey.md, docs/mcts-journey-2.md
    lines: [
      ['And then we made a mistake. A good one, as it turns out.',
        'Glitchy text: "a mistake".'],
      ['We tested our new player, and it found the perfect move seventy-three percent of the time. We tried to improve it, with more training and a bigger network. Nothing helped. So we declared seventy-three percent the ceiling: as good as a network this small could ever get.',
        'A bar rises to 73.3% and stops at a red line labeled "THE CEILING". Arrows labeled "more training" and "bigger network" bounce off it.'],
      ['It was not.',
        'The ceiling line cracks. "It wasn\'t."'],
      ['When we audited our own work, we found three problems. First, a real bug. After searching, the player picked the move with the best average result, instead of the move it had explored the most. Think of two restaurants: one with a single five-star review, and one with three hundred reviews averaging four and a half. That single review is probably luck.',
        'Problem card 1, "picked the lucky move": restaurant A, ★★★★★ from 1 review; restaurant B, ★★★★½ from 300 reviews. "picked A ✗".'],
      ['Second, the time limit leaked: a two-second cap ran four or five.',
        'Problem card 2, "a time limit that didn\'t work": a stopwatch set to 2 seconds runs on to 4.6.'],
      ['Third, the test was too small. That seventy-three came from just thirty positions. With so few, you cannot tell a real improvement from luck. So "nothing helped" really meant "we could not tell."',
        'Problem card 3, "too few test positions": a small block of 30 dots, then a big block of 600.'],
      ['So we fixed the bug and measured properly, on six hundred positions. And the ceiling disappeared. The more time the player got to think, the better it did: at one and a half seconds a move, seventy-eight percent. At five seconds, eighty-four. With no clock, just a fixed, generous amount of searching per move, ninety-six. Seventy-three was never the network\'s limit.',
        'The 73.3% ceiling line shatters. Three bars rise, same 600 positions, bug fixed: 1.5 seconds 77.5%, 5 seconds 84.0%, no clock 96.2%.'],
      ['But nobody wants to wait half a minute per move, so in the app it gets five seconds, and eighty-four is the number that matters. So we gave it more homework: exact answers, from the solver, for positions just past the opening book, where it was weakest. After retraining, eighty-nine percent, in the same five seconds.',
        'Two bars under "5 seconds per move, like in the app": before 84.0%, after 89.0%.'],
      ['On the positions where the old and new versions disagreed, the new one was right fifty-two times, the old one twenty-two. It is still not perfect, and a perfect opponent could beat it.',
        '"where they disagreed: new right 52 times, old right 22"'],
      ['The lesson: when an experiment tells you something is impossible, check the ruler before you believe it.',
        'A ruler with one crooked tick mark. "check the ruler first".'],
    ],
  },
  {
    id: 'future',
    title: 'Bigger boards',
    // sources: docs/variants-selfplay.md
    lines: [
      ['So what is next? Bigger boards.',
        'The triangle grows from 6 rows to 9.'],
      ['The solver\'s reach is measured in empty cells, not board size. It handles roughly the last fifteen.',
        'A row of boxes, one per move: blue for the opening book, gold for the solver\'s last-fifteen-cells zone.'],
      ['On our board, the book and the solver meet in the middle, so nothing is left unknown. But add three more rows, forty-five cells, and an opening book is far out of reach. The solver still only covers the last fifteen cells, so about thirty moves are unexplored.',
        'Two rows of boxes: today (blue meets gold), and 9 rows ("30 unexplored moves").'],
      ['Another idea, and maybe more fun: a diamond: two triangles sharing their long bottom row, thirty-six cells. The game ends with two empty cells, so two black holes, and a piece touching either one gets swallowed. Same story: about twenty moves in the middle that nobody can reach.',
        'A third row, diamond ("21 unexplored moves"), then a diamond board with two black holes.'],
      ['Out there, a computer will have to learn by playing against itself, this time with search and the solver to help, but with no answer key. We honestly do not know what it will find.',
        'Question marks drift through the unexplored zones.'],
    ],
  },
  {
    id: 'outro',
    title: 'Outro',
    lines: [
      ['Black Hole is simple enough to teach in a minute, and deep enough that its perfect strategy will not fit on a page.',
        'A slow, glowing replay of the perfect game.'],
      ['You can play it right now in your browser. Try the endgame puzzles, or take on our two computer opponents: Nightmare, which plays straight from the opening book and the solver, and Singularity, the neural network from this video.',
        'Three cards: Puzzles · Nightmare · Singularity. The website address.'],
      ['Go first. You are supposed to win by one point. Now you just have to find it.',
        'A black hole; "Go first. You\'re supposed to win by one."'],
    ],
  },
];
