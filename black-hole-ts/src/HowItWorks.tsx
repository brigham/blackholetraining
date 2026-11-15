import './HowItWorks.css'

// "How Nightmare works" and "How AlphaVoid works" (#/how/nightmare, #/how/alphavoid).
// Numbers come from docs/blog-outline.md, black-hole-py/ALPHAHOLE_PLAN.md and the
// opening-book build (book v3 manifest); keep them in sync if those change.

export type HowBot = 'nightmare' | 'alphavoid'

export default function HowItWorks({bot, onPlay}: {bot: HowBot; onPlay: () => void}) {
    return bot === 'nightmare' ? <Nightmare onPlay={onPlay}/> : <AlphaVoid onPlay={onPlay}/>
}

function Nightmare({onPlay}: {onPlay: () => void}) {
    return <article className="how-screen how-nightmare">
        <a className="back-link" href="#/explore">← Explore</a>
        <header className="section-intro">
            <p className="eyebrow">How Nightmare works</p>
            <h1>It already knows<br/>the <em>answer.</em></h1>
            <p>Nightmare doesn’t guess or learn. Every move it makes comes from an exact calculation of how the game ends with perfect play from both sides.</p>
        </header>

        <dl className="how-stats">
            <div><dt>6.9M</dt><dd>opening positions solved in advance</dd></div>
            <div><dt>16,000+</dt><dd>CPU-hours to solve them on rented cloud machines</dd></div>
            <div><dt>+1</dt><dd>the first player’s winning margin with perfect play</dd></div>
        </dl>

        <section className="how-section" aria-labelledby="nm-game">
            <h2 id="nm-game">One game, two halves</h2>
            <p>A game is twenty moves. Nightmare handles the first seven and the last thirteen in completely different ways.</p>
            <div className="move-strip" role="img" aria-label="Moves 1 to 7 come from the opening book; moves 8 to 20 are searched live in your browser.">
                {Array.from({length: 20}, (_, i) => <span key={i} className={i < 7 ? 'book' : 'live'}>{i + 1}</span>)}
            </div>
            <div className="move-strip-legend"><span><i className="book"/>Opening book</span><span><i className="live"/>Live search in your browser</span></div>
        </section>

        <section className="how-section" aria-labelledby="nm-book">
            <p className="how-step">1</p>
            <h2 id="nm-book">The opening book</h2>
            <p>The early game is where exact search is hopeless: from an empty board there are far too many ways the remaining moves can go. So that work was done ahead of time.</p>
            <p>Every position that can arise in the first six moves was solved exactly, all the way to the final score. Mirror images and rotations of the triangle are the same position, which cuts the count by about six, but it is still about <strong>6.9 million positions</strong>. Solving them took more than 16,000 CPU-hours on rented cloud machines, with a solver tuned until a benchmark position that once took two minutes took about three seconds.</p>
            <p>The result is a lookup table that ships with this site. For each of those positions it stores the exact final margin of every legal next move, which covers Nightmare’s choices through move seven. That is how we know the headline fact about this game: <strong>with perfect play, the first player wins by exactly one point.</strong></p>
        </section>

        <section className="how-section" aria-labelledby="nm-search">
            <p className="how-step">2</p>
            <h2 id="nm-search">The live search</h2>
            <p>From move eight on, Nightmare stops looking things up and starts calculating. The same solver, compiled to run in a web page, searches every remaining continuation on your own device. It skips lines it can prove don’t matter and remembers positions it has already seen, so even its first live move usually takes about a second.</p>
            <p>On a slow device it has time limits: once it has proven a win it may stop early rather than squeeze out an extra point, and in rare cases it gives up after 30 seconds and plays its best move so far.</p>
        </section>

        <section className="how-section" aria-labelledby="nm-mean">
            <p className="how-step">3</p>
            <h2 id="nm-mean">Why it’s a nightmare</h2>
            <p>Often several moves are equally perfect. A plain solver would pick one at random. In the opening, Nightmare looks one move further: for each perfect move, it counts how many of <em>your</em> replies keep your best result. Then it picks the move that leaves you the fewest.</p>
            <p className="rule-note">It never sacrifices a point to do this. It just chooses, among perfect moves, the one that makes your next move hardest to find.</p>
        </section>

        <section className="how-section" aria-labelledby="nm-you">
            <h2 id="nm-you">What that means for you</h2>
            <p>You move first, so you start with the one-point edge. Nightmare can’t take it from you. It can only wait. Make one move that gives up your edge, and it will never hand it back.</p>
        </section>

        <div className="how-actions">
            <button className="primary" onClick={onPlay}>Challenge Nightmare <span aria-hidden="true">↗</span></button>
            <a className="button secondary" href="#/how/alphavoid">How AlphaVoid works</a>
        </div>
    </article>
}

// Midgame accuracy of the shipped run (o2) by generation, 200-simulation search,
// plies 6–14 (ALPHAHOLE_PLAN.md).
const PROGRESS = [
    {gen: 10, pct: 73.3},
    {gen: 25, pct: 77.3},
    {gen: 35, pct: 82.0},
    {gen: 45, pct: 83.3},
]

function AlphaVoid({onPlay}: {onPlay: () => void}) {
    return <article className="how-screen how-alphavoid">
        <a className="back-link" href="#/explore">← Explore</a>
        <header className="section-intro">
            <p className="eyebrow">How AlphaVoid works</p>
            <h1>It taught<br/><em>itself.</em></h1>
            <p>AlphaVoid started out knowing only the rules. Everything else it learned by playing against itself. It never saw the opening book or the solver that Nightmare relies on.</p>
        </header>

        <dl className="how-stats">
            <div><dt>90,000</dt><dd>games against itself for the version you play</dd></div>
            <div><dt>83%</dt><dd>of its midgame moves match perfect play</dd></div>
            <div><dt>270 KB</dt><dd>the whole network, small enough to run in this page</dd></div>
        </dl>

        <section className="how-section" aria-labelledby="av-parts">
            <p className="how-step">1</p>
            <h2 id="av-parts">Instinct plus lookahead</h2>
            <p>AlphaVoid has two parts, the same recipe DeepMind used for AlphaZero.</p>
            <ul className="how-parts">
                <li><strong>A neural network</strong> looks at the board and gives two quick judgments: which moves look promising, and who is ahead and by how much. That’s its instinct.</li>
                <li><strong>A search</strong> (Monte Carlo tree search) uses that instinct to explore the most promising futures first, playing out thousands of possible continuations before it commits to a move.</li>
            </ul>
            <p>On this site it runs up to 2,000 of those simulations per move, for up to five seconds, entirely in your browser. Unlike Nightmare, it uses its own judgment all the way to the last move.</p>
        </section>

        <section className="how-section" aria-labelledby="av-loop">
            <p className="how-step">2</p>
            <h2 id="av-loop">Learning by playing itself</h2>
            <p>At the start, the network’s weights were random, so its instinct was noise. Training repeats one loop:</p>
            <ol className="how-loop">
                <li><strong>Play.</strong> It plays 2,000 games against itself, searching before every move.</li>
                <li><strong>Learn.</strong> The network is trained to predict what the search preferred and how each game actually ended.</li>
                <li><strong>Repeat.</strong> Better instinct makes the next round’s search sharper, which makes better lessons.</li>
            </ol>
            <p>The version you play is generation 45 of that loop. To keep the lessons clean, games are scored by the rules alone: when only six empty spaces remain, a brute-force check of every remaining move settles the final score. No stored answers are involved.</p>
        </section>

        <section className="how-section" aria-labelledby="av-judge">
            <p className="how-step">3</p>
            <h2 id="av-judge">Graded against perfect play</h2>
            <p>The solved positions behind Nightmare were never used to train AlphaVoid, but they make a perfect answer key. After every generation, we test it on hundreds of positions whose exact answers are known and count how often it picks a perfect move.</p>
            <div className="progress-chart" role="img" aria-label="Midgame moves matching perfect play: 73% at generation 10, 77% at 25, 82% at 35, 83% at 45.">
                {PROGRESS.map(({gen, pct}) => <div key={gen} className="progress-row">
                    <span className="progress-label">Gen {gen}</span>
                    <span className="progress-track"><span className="progress-bar" style={{width: `${pct}%`}}/></span>
                    <span className="progress-value">{Math.round(pct)}%</span>
                </div>)}
            </div>
            <p className="how-fine">Midgame positions (moves 7–15), 200 simulations per move.</p>
            <p>In a 100-game match against a network trained directly on the opening book, with no solver on either side, AlphaVoid won 62, drew 33 and lost 5.</p>
        </section>

        <section className="how-section" aria-labelledby="av-limits">
            <h2 id="av-limits">It isn’t perfect</h2>
            <p>Nightmare’s moves are calculated exactly. AlphaVoid’s are judgment calls, and it can get them wrong. In testing against perfect play with a lighter search than the site uses, it let about one game in seven slip to a worse result. With more time per move on the site it should do better, but we haven’t measured that yet.</p>
        </section>

        <div className="how-actions">
            <button className="primary" onClick={onPlay}>Play AlphaVoid <span aria-hidden="true">↗</span></button>
            <a className="button secondary" href="#/how/nightmare">How Nightmare works</a>
        </div>
    </article>
}
