import {lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore} from 'react'
import {useRegisterSW} from 'virtual:pwa-register/react'
import './App.css'
import BlackHoleGame from './BlackHole'
import BoardView from './BoardView'
import {Board} from './black_hole_game'
import type {Opponent} from './modelService'
import {useSolverHints} from './useSolverHints'
import {clearInProgressGame, loadInProgressGame, saveInProgressGame} from './gamePersistence'
import {decodeBoard, encodeBoard, shareBoard} from './shareLinks'
import {useGameSound} from './useGameSound'
import HintPanel from './HintPanel'
import {verifiedBestCell} from './progressiveHints'
import {FIRST_HINT_STAGE} from './progressiveHints'
import type {HintStage} from './progressiveHints'
import * as features from './features'

const Tutorial = lazy(() => import('./Tutorial'))
// Same test as features.PUZZLES, inlined: the bundler only drops the lazy
// chunk (and its service-worker precache entry) when the condition folds here.
const PuzzleMode = (import.meta.env.VITE_FEATURE_PUZZLES === 'true' || (import.meta.env.VITE_FEATURE_PUZZLES !== 'false' && import.meta.env.DEV))
    ? lazy(() => import('./PuzzleMode')) : null
const Replay = lazy(() => import('./Replay'))
const HowItWorks = lazy(() => import('./HowItWorks'))
const ModelLoader = lazy(() => import('./ModelLoader').then(module => ({default: module.ModelLoader})))

type Difficulty = 'easy' | 'medium' | 'hard' | 'nightmare' | 'mcts' | 'alphahole' | 'alphahole2' | 'heuristic'
/** `blue` picks a different AI for Blue (player 1) when two AIs play each other; otherwise both use `difficulty`. */
type Settings = {rows: number; difficulty: Difficulty; players: (1 | 2)[]; blue?: Difficulty}
type NumberMode = 'off' | 'margins' | 'cellpoints' | 'stepcost'
/** Aids used during a game, recorded so assisted games can be told apart (e.g. in telemetry). */
export type Assist = 'hint' | 'answer-key' | 'math-helper' | 'step-cost'
const NUMBER_MODES: {id: NumberMode; label: string; caption: string; assist?: Assist}[] = [
    {id: 'off', label: 'Off', caption: 'Math helper does the counting around each space. Answer key shows how every move ends with perfect play.'},
    {id: 'cellpoints', label: 'Math helper', assist: 'math-helper', caption: 'Each empty space shows how many more points one side would lose if it became the black hole. The color shows who. On touch screens, tap once to preview and again to place.'},
    {id: 'margins', label: 'Answer key', assist: 'answer-key', caption: 'W, D or L and your final margin with perfect play, for every move. It stays on until you turn it off.'},
    ...(features.STEP_COST_OVERLAY ? [{id: 'stepcost' as const, label: 'Step cost', assist: 'step-cost' as const, caption: 'Tactical step cost scores each move (lower is better; gold is lowest cost). Tap once to preview and again to place.'}] : []),
]
const SOLVER_LIMITS = {winSeconds: 10, drawSeconds: 20, limitSeconds: 30}
const LEVELS: {id: Difficulty; label: string; description: string}[] = [
    {id: 'easy', label: 'Easy', description: 'Room to experiment and learn the board.'},
    {id: 'medium', label: 'Medium', description: 'A thoughtful opponent for your next game.'},
    {id: 'hard', label: 'Hard', description: 'A tougher test of every placement.'},
    {id: 'alphahole', label: 'AlphaVoid', description: 'Self-taught neural search. Expect a real fight.'},
    {id: 'alphahole2', label: 'AlphaVoid II', description: 'AlphaVoid with a bigger network. Experimental.'},
]
const WATCHABLE: {id: Difficulty; label: string}[] = [
    {id: 'easy', label: 'Easy'},
    {id: 'medium', label: 'Medium'},
    {id: 'hard', label: 'Hard'},
    {id: 'nightmare', label: 'Nightmare'},
    {id: 'alphahole', label: 'AlphaVoid'},
    {id: 'alphahole2', label: 'AlphaVoid II'},
    ...(features.SINGULARITY ? [{id: 'mcts' as const, label: 'Singularity'}] : []),
    ...(features.CLASSIC ? [{id: 'heuristic' as const, label: 'Classic'}] : []),
]
function makeOpponent(rows: number, difficulty: Difficulty): Opponent {
    if (rows === 5) return {kind: 'solver', name: 'Perfect'}
    switch (difficulty) {
        case 'easy': return {kind: 'book-easy', name: 'Easy'}
        case 'medium': return {kind: 'book-medium', name: 'Medium'}
        case 'hard': return {kind: 'book-hard', name: 'Hard'}
        case 'nightmare': return {kind: 'book-nightmare', name: 'Nightmare'}
        case 'mcts': return {kind: 'mcts', name: 'Singularity', sims: 2000, k: 12, maxMillis: 5000}
        case 'alphahole': return {kind: 'mcts', name: 'AlphaVoid', sims: 2000, k: 1, maxMillis: 5000, model: 'alphahole'}
        case 'alphahole2': return {kind: 'mcts', name: 'AlphaVoid II', sims: 2000, k: 1, maxMillis: 5000, model: 'alphahole2'}
        case 'heuristic': return {kind: 'phase', name: 'Classic'}
    }
}
function readFlag(key: string) {
    try { return localStorage.getItem(key) === 'true' } catch { return false }
}
function writeFlag(key: string, value: boolean) {
    try { localStorage.setItem(key, String(value)) } catch { /* Storage is optional. */ }
}
function subscribeRoute(callback: () => void) {
    window.addEventListener('hashchange', callback)
    return () => window.removeEventListener('hashchange', callback)
}
function navigate(path: string) { window.location.hash = `/${path}` }
function initialDifficulty(id?: string): Difficulty {
    if (['easy', 'medium', 'hard', 'nightmare', 'mcts', 'alphahole', 'alphahole2', 'heuristic'].includes(id ?? '')) return id as Difficulty
    return 'easy'
}
const HERO_BOARD = [[5, 0], [5, 5], [0, 0], [4, 2], [3, 0], [2, 2], [5, 2], [3, 3], [2, 0], [4, 3], [4, 0], [5, 4]]
    .reduce((board, [row, col]) => board.play(row, col), new Board())

export default function App() {
    const [restored] = useState(loadInProgressGame)
    const [board, setBoard] = useState(() => restored?.board ?? new Board())
    const [settings, setSettings] = useState<Settings>(() => ({rows: restored?.board.rows ?? 6,
        difficulty: initialDifficulty(restored?.selectedModelId), players: restored?.aiPlayers ?? [2],
        blue: restored?.blueModelId ? initialDifficulty(restored.blueModelId) : undefined}))
    const [assists, setAssists] = useState<Assist[]>(() => (restored?.assists ?? []) as Assist[])
    const noteAssist = (assist: Assist) => setAssists(list => list.includes(assist) ? list : [...list, assist])
    const [watch, setWatch] = useState<{blue: Difficulty; orange: Difficulty}>({blue: 'alphahole', orange: 'nightmare'})
    const [draft, setDraft] = useState<Settings>({rows: 6, difficulty: 'easy', players: [2]})
    const [hintRequest, setHintRequest] = useState<{board: Board; stage: HintStage} | null>(null)
    const hintStage = hintRequest?.board === board ? hintRequest.stage : 0
    const setHintStage = (stage: HintStage) => { setHintRequest({board, stage}); if (stage >= 2) noteAssist('hint') }
    const [numericOverlay, setNumericOverlay] = useState<NumberMode>('off')
    const numberMode = NUMBER_MODES.find(mode => mode.id === numericOverlay) ?? NUMBER_MODES[0]
    const showAllHints = hintStage === 3 || numericOverlay === 'margins'
    const [learned, setLearned] = useState(() => readFlag('black-hole:learned'))
    const [sound, setSound] = useState(() => readFlag('black-hole:sound'))
    const [shareStatus, setShareStatus] = useState('')
    const route = useSyncExternalStore(subscribeRoute, () => window.location.hash === '' ? '' : window.location.hash.startsWith('#/') ? window.location.hash.slice(2) : 'invalid', () => '')
    const segments = route.split('/')
    const [page, payload] = segments
    const reviewPayload = page === 'review' && segments.length === 3 && ['1', '2', 'both'].includes(payload) ? segments[2] : undefined
    const sharedBoard = useMemo(() => reviewPayload ? decodeBoard(reviewPayload) : page !== 'review' && payload && segments.length === 2 ? decodeBoard(payload) : null, [page, payload, segments.length, reviewPayload])
    const reviewPlayers = useMemo<(1 | 2)[]>(() => payload === '1' ? [1] : payload === '2' ? [2] : [1, 2], [payload])
    const isGame = page === 'play'
    const howBot = page === 'how' && segments.length === 2 && (payload === 'nightmare' || payload === 'alphavoid') ? payload : undefined
    const resumable = board.filled > 0 && !board.isGameOver()
    const {needRefresh: [needRefresh], updateServiceWorker} = useRegisterSW()
    useGameSound(board, sound && isGame)
    const humanTurn = isGame && !settings.players.includes(board.nextMove() > 0 ? 1 : 2)
    const {hints, pending: hintsPending} = useSolverHints(board, (hintStage >= 2 || numericOverlay === 'margins') && humanTurn)
    const bestCell = verifiedBestCell(board, hints, hintsPending)
    const opponent = useMemo(() => makeOpponent(settings.rows, settings.difficulty), [settings.rows, settings.difficulty])
    const blueOpponent = useMemo(() => settings.players.length === 2 && settings.blue && settings.blue !== settings.difficulty
        ? makeOpponent(settings.rows, settings.blue) : null, [settings.rows, settings.players.length, settings.blue, settings.difficulty])
    const opponentName = opponent.kind === 'model' ? opponent.model.name : opponent.name
    const playerNames: [string, string] = settings.players.length === 0 ? ['Player 1', 'Player 2']
        : settings.players.length === 2 ? blueOpponent ? [blueOpponent.kind === 'model' ? blueOpponent.model.name : blueOpponent.name, opponentName] : [`${opponentName} 1`, `${opponentName} 2`]
        : settings.players.includes(1) ? [opponentName, 'You'] : ['You', opponentName]

    useEffect(() => {
        if (board.filled === 0 || board.isGameOver()) { clearInProgressGame(); return }
        saveInProgressGame(board, {aiPlayers: settings.players, playerName: 'You', selectedModelId: settings.difficulty,
            useBookOpponent: true, allowUndo: true, showHints: false, showHintValues: false, showCellPoints: false,
            ...(settings.blue ? {blueModelId: settings.blue} : {}), ...(assists.length ? {assists} : {})})
    }, [board, settings, assists])
    useEffect(() => {
        const title = page === 'play' ? 'Play' : page === 'learn' ? 'Learn to play' : page === 'puzzles' || page === 'puzzle' ? 'Puzzles'
            : page === 'replay' || page === 'review' ? 'Game review' : page === 'from' ? sharedBoard?.isGameOver() ? 'Game review' : 'Play from here' : page === 'explore' ? 'Explore' : page === 'rules' ? 'How to play'
            : howBot === 'nightmare' ? 'How Nightmare works' : howBot === 'alphavoid' ? 'How AlphaVoid works' : ''
        document.title = title ? `${title} · Black Hole` : 'Black Hole · Twenty pieces. One empty space.'
        document.getElementById('main')?.focus({preventScroll: true})
        window.scrollTo({top: 0})
    }, [page, howBot, sharedBoard])

    function startGame(config: Settings = {rows: 6, difficulty: 'alphahole', players: [2]}, start?: Board) {
        setSettings(config)
        setBoard(start ?? new Board(config.rows))
        setHintRequest(null)
        setNumericOverlay('off')
        setAssists([])
        setShareStatus('')
        navigate('play')
    }
    /** Start a game from `position`, the visitor playing the side to move against Nightmare (perfect play on 5 rows). */
    function startFrom(position: Board) {
        startGame({rows: position.rows, difficulty: 'nightmare', players: [position.nextMove() > 0 ? 2 : 1]}, position)
    }
    /** From a replay: start right away, unless that would replace a game in progress; then the #/from page asks first. */
    function playFromReplay(position: Board) {
        if (resumable && encodeBoard(position) !== encodeBoard(board)) navigate(`from/${encodeBoard(position)}`)
        else startFrom(position)
    }
    function finishLesson() {
        setLearned(true)
        writeFlag('black-hole:learned', true)
        if (resumable) navigate('play')
        else startGame()
    }
    async function shareGame() {
        try {
            const result = await shareBoard('replay', board)
            setShareStatus(result === 'copied' ? 'Replay link copied.' : 'Replay shared.')
        } catch (error) { setShareStatus(error instanceof Error ? error.message : 'Could not share this game.') }
    }
    const toggleSound = () => setSound(value => { writeFlag('black-hole:sound', !value); return !value })
    const fallback = <div className="loading-panel" role="status"><span className="orbit-loader"/>Getting the board ready…</div>

    return <div className={`app-shell${isGame ? " is-playing" : ""}`}>
        <a href="#main" className="skip-link" onClick={event => {event.preventDefault(); document.getElementById('main')?.focus()}}>Skip to game</a>
        <header className="site-header">
            <a className="wordmark" href="#/" aria-label="Black Hole home"><span className="brand-hole" aria-hidden="true"/>BLACK HOLE</a>
            <nav aria-label="Main navigation">
                {features.PUZZLES && <a href="#/puzzles" aria-current={page === 'puzzles' || page === 'puzzle' ? 'page' : undefined}>Puzzles</a>}
                <a href="#/explore" aria-current={page === 'explore' ? 'page' : undefined}>Explore</a>
                <a href="#/rules" aria-current={page === 'rules' ? 'page' : undefined}>How to play</a>
            </nav>
        </header>
        {needRefresh && !isGame && page !== 'puzzles' && page !== 'puzzle' && page !== 'review' && <div className="update-banner" role="status">
            A new version is ready. <button className="text-button" onClick={() => void updateServiceWorker()}>Update</button>
        </div>}
        <main id="main" tabIndex={-1}>
            <Suspense fallback={fallback}>
                {!page ? <>
                    <section className="hero">
                        <div className="hero-copy">
                            <p className="eyebrow">A small game. A big pull.</p>
                            <h1>Twenty pieces.<br/>One <em>empty space.</em></h1>
                            <p className="hero-description">Keep your biggest numbers out of the black hole. A little placement game with a surprisingly deep ending.</p>
                            <div className="hero-actions">
                                {resumable ? <><button className="primary" onClick={() => navigate('play')}>Continue game <span aria-hidden="true">↗</span></button>
                                    <button className="secondary" onClick={() => navigate('setup')}>New game</button></>
                                    : <button className="primary" onClick={() => startGame()}>Play now <span aria-hidden="true">↗</span></button>}
                                <a className="button secondary" href="#/learn">Learn by playing</a>
                            </div>
                            <p className="hero-note">Free to play · No account needed · Made for curious minds</p>
                        </div>
                        <div className="hero-board" aria-label="A game of Black Hole, with blue and orange numbered pieces">
                            <div className="hero-board-glow"/>
                            <BoardView board={HERO_BOARD} onCellClick={() => {}} canPlay={false}/>
                            <div className="board-caption"><span className="tiny-dot blue"/> YOU <span className="caption-rule"/> THE UNEXPECTED <span className="tiny-dot orange"/></div>
                        </div>
                    </section>
                    <section className="alphahole-feature" aria-labelledby="alphahole-feature-title">
                        <span className="alphahole-feature-mark" aria-hidden="true">∅</span>
                        <div className="alphahole-feature-copy">
                            <p className="eyebrow">Learned from nothing</p>
                            <h2 id="alphahole-feature-title">Meet <em>AlphaVoid.</em></h2>
                            <p>It started out knowing only the rules. It never saw the opening book or the endgame solver. It taught itself by playing against itself, and it searches with its own network all the way to the last move.</p>
                            <button className="primary" onClick={() => startGame({rows: 6, difficulty: 'alphahole', players: [2]})}>Play AlphaVoid <span aria-hidden="true">↗</span></button>
                            <a className="how-link" href="#/how/alphavoid">How it taught itself →</a>
                        </div>
                        <dl className="alphahole-stats">
                            <div><dt>0</dt><dd>solved positions seen in training</dd></div>
                            <div><dt>83%</dt><dd>of midgame moves match perfect play</dd></div>
                            <div><dt>62–33</dt><dd>head to head against {features.SINGULARITY ? 'Singularity’s book-trained network' : 'a network trained on the opening book'}</dd></div>
                        </dl>
                    </section>
                    <section className={`home-paths${features.PUZZLES ? '' : ' single'}`} aria-label="More ways to play">
                        {features.PUZZLES && <a className="path-card" href="#/puzzles"><span className="card-symbol" aria-hidden="true">✦</span><div><span className="eyebrow">A few moves from victory</span><h2>Find the finish.</h2><p>Ten endgame puzzles. How many stars can you earn?</p></div><span aria-hidden="true">↗</span></a>}
                        <a className="path-card video-card" href="#/explore"><span className="card-symbol" aria-hidden="true">+1</span><div><span className="eyebrow">{import.meta.env.VITE_VIDEO_URL ? 'The challenge from the video' : 'The one-point challenge'}</span><h2>Go first. Win by one.</h2><p>{features.SINGULARITY ? 'Meet Nightmare, Singularity and AlphaVoid.' : 'Meet Nightmare and AlphaVoid.'} Put the idea to the test.</p></div><span aria-hidden="true">↗</span></a>
                    </section>
                </> : page === 'learn' ? <Tutorial onFinish={finishLesson}/>
                    : PuzzleMode && page === 'puzzles' ? <PuzzleMode onExit={() => navigate('')}/>
                    : PuzzleMode && page === 'puzzle' ? (sharedBoard ? <PuzzleMode key={payload} sharedBoard={sharedBoard} onExit={() => navigate('')}/> : <InvalidLink/>)
                    : page === 'replay' || page === 'review' ? (sharedBoard ? <Replay key={route} board={sharedBoard} players={page === 'review' ? reviewPlayers : undefined}
                        onBack={() => navigate(board.filled > 0 && encodeBoard(board) === encodeBoard(sharedBoard) ? 'play' : '')}
                        onPlay={() => resumable ? navigate('play') : startGame(settings)} onPlayFrom={playFromReplay}/> : <InvalidLink/>)
                    : page === 'from' ? (!sharedBoard ? <InvalidLink/>
                        : sharedBoard.isGameOver() ? <Replay key={route} board={sharedBoard} onBack={() => navigate('')} onPlay={() => resumable ? navigate('play') : startGame(settings)} onPlayFrom={playFromReplay}/>
                        : <PlayFrom board={sharedBoard} resumable={resumable} replayHref={`#/replay/${payload}`}
                            onPlay={() => startFrom(sharedBoard)}/>)
                    : page === 'play' ? <section className="play-screen" aria-label="Play Black Hole">
                        <div className="play-heading"><a className="back-link" href="#/">← Home</a><p className="eyebrow">{settings.players.length === 0 ? 'Pass & play' : settings.players.length === 2 ? 'Watch a game' : `${opponentName} · Practice`}</p><button className="icon-button" aria-pressed={sound} onClick={toggleSound}>{sound ? 'Sound on' : 'Sound off'}</button></div>
                        {!learned && board.filled < 3 && <div className="first-game-tip">The last empty space swallows its neighbors. <a href="#/learn">Quick lesson</a><button className="text-button" aria-label="Dismiss introduction" onClick={() => {setLearned(true); writeFlag('black-hole:learned', true)}}>Got it</button></div>}
                        <BlackHoleGame board={board} setBoard={setBoard} playerNames={playerNames}
                            showUndoButton={false}
                            humanPlayer={settings.players.length === 1 ? settings.players[0] === 1 ? 2 : 1 : undefined}
                            hints={showAllHints ? hints : undefined} hintsPending={showAllHints && hintsPending} suggestedCell={hintStage === 2 ? bestCell : undefined} numericOverlay={hintStage === 3 ? 'margins' : numericOverlay} canPlay={humanTurn && !board.isGameOver()}/>
                        {settings.players.length > 0 && !board.isGameOver() && <div className="opponent-status">{blueOpponent ? <>
                            <ModelLoader key={`blue-${settings.rows}-${settings.blue}`} board={board} setBoard={setBoard} players={[1]} opponent={blueOpponent} solverLimits={SOLVER_LIMITS} paced/>
                            <ModelLoader key={`orange-${settings.rows}-${settings.difficulty}`} board={board} setBoard={setBoard} players={[2]} opponent={opponent} solverLimits={SOLVER_LIMITS} paced/>
                        </> : <ModelLoader key={`${settings.rows}-${settings.difficulty}`} board={board} setBoard={setBoard} players={settings.players} opponent={opponent} solverLimits={SOLVER_LIMITS}/>}</div>}
                        <div className="game-toolbar">
                            {settings.players.length < 2 && <button className="secondary" disabled={(!humanTurn && !board.isGameOver()) || board.filled === 0} onClick={() => {
                                let previous = board.undoMove()
                                while (previous.filled > 0 && settings.players.includes(previous.nextMove() > 0 ? 1 : 2)) previous = previous.undoMove()
                                setBoard(previous)
                                setShareStatus('')
                            }}>Undo move</button>}
                            {!board.isGameOver() && settings.players.length < 2 && <button className="secondary" aria-pressed={hintStage > 0} onClick={() => setHintStage(hintStage ? 0 : FIRST_HINT_STAGE)}>{hintStage ? 'Hide hint' : 'Hint'}</button>}
                            {board.filled > 0 && <><button className="secondary" onClick={() => navigate(`review/${settings.players.length === 1 ? settings.players[0] === 1 ? '2' : '1' : 'both'}/${encodeBoard(board)}`)}>Review game</button><button className="secondary" onClick={() => void shareGame()}>Share game</button></>}
                            <a className="button text-button" href="#/setup">New game options</a>
                        </div>
                        <p className="share-status" role="status">{shareStatus}</p>
                        <HintPanel board={board} stage={hintStage} onStage={setHintStage} pending={hintsPending} bestCell={bestCell} available={humanTurn}/>
                        {settings.players.length < 2 && <section className="board-numbers" aria-labelledby="board-numbers-label">
                            <p id="board-numbers-label" className="eyebrow">Board numbers</p>
                            <div className="segmented" role="group" aria-labelledby="board-numbers-label">{NUMBER_MODES.map(mode => <button key={mode.id} aria-pressed={numericOverlay === mode.id}
                                onClick={() => { setNumericOverlay(mode.id); if (mode.assist) noteAssist(mode.assist) }}>{mode.label}</button>)}</div>
                            <p className="muted">{numberMode.caption}</p>
                        </section>}
                    </section>
                    : page === 'setup' ? <section className="setup-screen panel">
                        <p className="eyebrow">Make yourself at home</p><h1>Your next game.</h1><p>Pick an opponent, or share the board with a friend.</p>
                        {resumable && <a className="resume-link" href="#/play">Continue your current game →</a>}
                        <fieldset><legend>Opponent</legend><div className="difficulty-options">{LEVELS.map(level => <button key={level.id} aria-pressed={draft.difficulty === level.id} className={draft.difficulty === level.id ? 'choice selected' : 'choice'} onClick={() => setDraft({...draft, difficulty: level.id})}><strong>{level.label}</strong><span>{level.description}</span></button>)}</div></fieldset>
                        <fieldset><legend>Who’s playing?</legend><div className="segmented"><button aria-pressed={draft.players.length === 1 && draft.players[0] === 2} onClick={() => setDraft({...draft, players: [2]})}>You go first</button><button aria-pressed={draft.players.length === 1 && draft.players[0] === 1} onClick={() => setDraft({...draft, players: [1]})}>Opponent goes first</button><button aria-pressed={draft.players.length === 0} onClick={() => setDraft({...draft, players: []})}>Two players · one device</button></div></fieldset>
                        <button className="primary" onClick={() => startGame(draft)}>{resumable ? 'Replace current game & play' : 'Start game'} <span aria-hidden="true">↗</span></button><p className="muted">Undo and hints are available while you practice.</p><a className="back-link" href="#/explore">Looking for a bigger challenge? Explore →</a>
                    </section>
                    : page === 'explore' ? <section className="explore-screen">
                        <div className="section-intro"><p className="eyebrow">Go a little deeper</p><h1>You’re supposed<br/>to win by <em>one.</em></h1><p>With perfect play, the first player wins the standard game by one point. Finding those moves is the challenge.</p></div>
                        <div className="challenge-grid">
                            <article className="challenge-card alphahole featured"><span className="challenge-mark" aria-hidden="true">∅</span><p className="eyebrow">Learned from scratch</p><h2>AlphaVoid</h2><p>Never shown an opening book or endgame solver: it taught itself by playing millions of moves against itself, and searches with neural MCTS all the way to the end.</p><p className="challenge-stat">Won 62 of 100 test games against {features.SINGULARITY ? 'Singularity’s network' : 'a network trained on the opening book'}, with no solver on either side.</p><button className="primary" onClick={() => startGame({rows: 6, difficulty: 'alphahole', players: [2]})}>Meet AlphaVoid</button><a className="how-link" href="#/how/alphavoid">How it works →</a></article>
                            <article className="challenge-card nightmare"><span className="challenge-mark" aria-hidden="true">+1</span><p className="eyebrow">{import.meta.env.VITE_VIDEO_URL ? 'From the video' : 'Test your strategy'}</p><h2>Nightmare</h2><p>An opening book and exact endgame search. Take the first move and see how long you can keep the advantage.</p><button className="secondary" onClick={() => startGame({rows: 6, difficulty: 'nightmare', players: [2]})}>Challenge Nightmare</button><a className="how-link" href="#/how/nightmare">How it works →</a></article>
                            {features.SINGULARITY && <article className="challenge-card singularity"><span className="challenge-mark" aria-hidden="true">◎</span><p className="eyebrow">{import.meta.env.VITE_VIDEO_URL ? 'From the video' : 'Test your strategy'}</p><h2>Singularity</h2><p>A neural opponent that searches ahead. Expect a few seconds of thinking on tougher moves.</p><button className="secondary" onClick={() => startGame({rows: 6, difficulty: 'mcts', players: [2]})}>Meet Singularity</button></article>}
                        </div>
                        {resumable && <p className="muted">Starting a challenge replaces your current game. <a href="#/play">Continue it instead.</a></p>}
                        <details className="explore-tools panel"><summary>More ways to explore</summary><div className="explore-tool-grid"><div><h3>A smaller universe</h3><p>Five rows, seven pieces each, and a perfect opponent.</p><button className="secondary" onClick={() => startGame({rows: 5, difficulty: 'hard', players: [2]})}>Play the small board</button></div>{features.CLASSIC && <div><h3>Simple rules, smart moves</h3><p>Play against an opponent guided by a few strategic rules.</p><button className="secondary" onClick={() => startGame({rows: 6, difficulty: 'heuristic', players: [2]})}>Play Classic</button></div>}<div><h3>Watch it unfold</h3><p>Pick two opponents, let them play, then step through the moves.</p>
                            <div className="watch-picker">{(['blue', 'orange'] as const).map(side => <label key={side} className={`watch-side ${side}`}>{side === 'blue' ? 'Blue' : 'Orange'}
                                <select value={watch[side]} onChange={event => setWatch({...watch, [side]: event.target.value as Difficulty})}>{WATCHABLE.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>)}</div>
                            <button className="secondary" onClick={() => startGame({rows: 6, difficulty: watch.orange, blue: watch.blue, players: [1, 2]})}>Watch a game</button></div></div></details>
                        <a className="back-link" href="#/setup">← Set up a regular game</a>
                    </section>
                    : howBot ? <HowItWorks key={howBot} bot={howBot} onPlay={() => startGame({rows: 6, difficulty: howBot === 'nightmare' ? 'nightmare' : 'alphahole', players: [2]})}/>
                    : page === 'rules' ? <section className="rules-screen panel"><p className="eyebrow">Your only decision: where.</p><h1>A little space<br/>for strategy.</h1><ol className="rules-list"><li><strong>Take turns placing numbers.</strong><p>Blue goes first. Each player places 1 through 10, in order, in any empty space.</p></li><li><strong>Leave one space empty.</strong><p>Twenty pieces fill a board with twenty-one spaces. The one left over becomes the black hole.</p></li><li><strong>Keep your points out of the hole.</strong><p>Every piece directly next to the black hole is lost. Whoever has the most points left wins.</p></li></ol><p className="rule-note">A piece is safe once all its neighboring spaces are filled. “Safe points” counts those pieces during the game.</p><div className="hero-actions"><a className="button primary" href="#/learn">Try it for yourself</a><button className="secondary" onClick={() => resumable ? navigate('play') : startGame()}>{resumable ? 'Continue game' : 'Play now'}</button></div><p className="credits">Black Hole is a game by Walter Joris, popularized by Ben Orlin in <cite>Math Games with Bad Drawings</cite>. This site, its solver and its AI opponents were built by Brigham Brown.</p></section>
                    : <section className="panel not-found"><h1>Lost in space?</h1><p>That page isn’t here. Your next game is.</p><a className="button primary" href="#/">Back to home</a></section>}
            </Suspense>
        </main>
        <footer className="site-footer"><span>BLACK HOLE <span className="footer-dot">·</span> A game of what’s left.</span><span className="footer-credit">Site, solver & AI by Brigham Brown</span><a href="#/rules">Rules & credits</a>{import.meta.env.VITE_VIDEO_URL && <a href={import.meta.env.VITE_VIDEO_URL} target="_blank" rel="noreferrer">Watch the story ↗</a>}</footer>
    </div>
}
/** Landing page for `#/from/<payload>`: shows a shared position and starts a game from it, with the visitor playing the side to move. */
function PlayFrom({board, resumable, replayHref, onPlay}: {board: Board; resumable: boolean; replayHref: string; onPlay: () => void}) {
    const side = board.nextMove() > 0 ? 'Blue' : 'Orange'
    const opponent = board.rows === 5 ? 'a perfect opponent' : 'Nightmare, which plays perfectly'
    return <section className="setup-screen panel play-from">
        <p className="eyebrow">Shared position · Move {board.filled + 1} of {board.cellCount - 1}</p>
        <h1>Take it<br/>from <em>here.</em></h1>
        <p>You play {side}, the side to move, against {opponent}.</p>
        <div className="play-from-board"><BoardView board={board} onCellClick={() => {}} canPlay={false}/></div>
        <button className="primary" onClick={onPlay}>Play from here <span aria-hidden="true">↗</span></button>
        {resumable && <p className="muted">This replaces your current game. <a href="#/play">Continue it instead.</a></p>}
        {board.filled > 0 && <a className="back-link" href={replayHref}>Watch the game so far →</a>}
    </section>
}
function InvalidLink() {
    return <section className="panel not-found"><h1>This link lost its orbit.</h1><p>The shared position couldn’t be read. Ask for a new link, or start a game of your own.</p><a className="button primary" href="#/">Back to home</a></section>
}
