import {useEffect, useMemo, useRef, useState} from 'react'
import {useRegisterSW} from 'virtual:pwa-register/react'
import './App.css'
import BlackHoleGame from "./BlackHole.tsx";
import {Board, DEFAULT_BOARD_ROWS} from './black_hole_game';
import {ModelLoader} from "./ModelLoader";
import Tutorial from "./Tutorial";
import PuzzleMode from './PuzzleMode';
import {type Opponent} from "./modelService";
import {buildGameRecord, submitLoss} from "./telemetry";
import {useSolverHints} from "./useSolverHints";
import {clearInProgressGame, loadInProgressGame, saveInProgressGame} from "./gamePersistence";

type Page = 'START' | 'SETUP' | 'TUTORIAL' | 'GAME' | 'PUZZLES';

type ConfigureOptions = { 'destination': Page };

const SMALL_BOARD_ROWS = 5;
// Classic Konami code; keyboard-only, so touch devices unlock the same menu
// by entering XYZZY as their player name instead.
const KONAMI_CODE = [
    'ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown',
    'ArrowLeft', 'ArrowRight', 'KeyB', 'KeyA', 'Enter',
];

function App() {
    const [restoredGame] = useState(loadInProgressGame);
    const [boardSize, setBoardSize] = useState<number>(restoredGame?.board.rows ?? DEFAULT_BOARD_ROWS);
    const [board, setBoard] = useState(() => restoredGame?.board ?? new Board(DEFAULT_BOARD_ROWS));
    const [page, setPage] = useState<Page>('START');
    const [aiPlayers, setAiPlayers] = useState<(1 | 2)[]>(restoredGame?.aiPlayers ?? [2]);
    const [playerName, setPlayerName] = useState(restoredGame?.playerName ?? 'Player');
    const [sawTutorial, setSawTutorial] = useState(Boolean(restoredGame));
    const [aiDifficulty, setAiDifficulty] = useState<'easy' | 'heuristic' | 'medium' | 'hard' | 'nightmare' | 'mcts'>(() => {
        if (restoredGame) {
            const id = restoredGame.selectedModelId;
            if (id === 'easy' || id === 'heuristic' || id === 'medium' || id === 'hard' || id === 'nightmare' || id === 'mcts') {
                return id;
            }
            if (restoredGame.useBookOpponent) {
                return 'hard';
            }
            if (id === 'v0') return 'easy';
            if (id === 'v12') return 'medium';
            if (id === 'v30') return 'hard';
            if (id === 'gen2_26_v2aa') return 'nightmare';
        }
        return 'medium';
    });
    const [allowUndo, setAllowUndo] = useState(restoredGame?.allowUndo ?? false);
    const [showHints, setShowHints] = useState(restoredGame?.showHints ?? false);
    const [numericOverlay, setNumericOverlay] = useState<'off' | 'margins' | 'cellpoints' | 'selfharm'>(() => {
        if (restoredGame?.showHintValues) return 'margins';
        if (restoredGame?.showSelfHarm) return 'selfharm';
        if (restoredGame?.showCellPoints) return 'cellpoints';
        return 'off';
    });
    const [cheatsUnlocked, setCheatsUnlocked] = useState(false);

    function unlockCheats() {
        setCheatsUnlocked(true);
    }

    useEffect(() => {
        if (cheatsUnlocked) return;
        let progress = 0;
        function onKeyDown(e: KeyboardEvent) {
            if (e.code === KONAMI_CODE[progress]) {
                progress++;
                if (progress === KONAMI_CODE.length) {
                    unlockCheats();
                }
            } else {
                progress = e.code === KONAMI_CODE[0] ? 1 : 0;
            }
        }
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [cheatsUnlocked]);

    const {
        needRefresh: [needRefresh],
        updateServiceWorker,
    } = useRegisterSW();

    const isSmallBoard = boardSize === SMALL_BOARD_ROWS;
    const showUpdatePrompt = needRefresh && page !== 'PUZZLES' && (page !== 'GAME' || board.isGameOver());

    // Solver hints are a cheat for the human: only compute them on a human's
    // turn (never while the AI is thinking or when watching the AI play itself).
    const sideToMove = board.nextMove() > 0 ? 1 : 2;
    const humanToMove = page === 'GAME' && !aiPlayers.includes(sideToMove);
    const canPlay = humanToMove && !board.isGameOver();
    const {hints, pending: hintsPending} = useSolverHints(board, showHints && humanToMove);

    // On the small board the trained models don't apply; use the perfect solver.
    const opponent = useMemo<Opponent>(() => {
        if (isSmallBoard) {
            return {kind: 'solver', name: 'Perfect Solver'};
        }
        switch (aiDifficulty) {
            case 'easy':
                return {kind: 'book-easy', name: 'Easy'};
            case 'heuristic':
                // Rule-based, no search until the last 4 empty cells
                // (src/phaseBot.ts). About as likely to win as Easy, but it
                // never throws a game away with a random move.
                return {kind: 'phase', name: 'Heuristic'};
            case 'medium':
                return {kind: 'book-medium', name: 'Medium'};
            case 'hard':
                return {kind: 'book-hard', name: 'Hard'};
            case 'nightmare':
                return {kind: 'book-nightmare', name: 'Nightmare'};
            case 'mcts':
                // Net-guided PUCT opponent, no opening book (the WASM bridge
                // enables the embedded policy/value net by default). maxMillis
                // is the real strength knob: mid-game frontier solves dominate
                // cost, so the wall-clock cap binds long before sims does
                // (sims only needs to be high enough not to truncate the cheap
                // opening). Gap-eval (n=600, plies 6-8, gap-distilled net):
                // ~5s/move scores 89.0% optimal / 6.2% flip; uncapped scores
                // 96.8% but needs ~30s/move. More sims monotonically helps
                // when uncapped (an earlier note here claiming 200 sims beat
                // 800 did not reproduce; see black-hole-go/NEURAL_MCTS.md).
                return {kind: 'mcts', name: 'Singularity', sims: 2000, k: 12, maxMillis: 5000};
            default:
                return {kind: 'book-medium', name: 'Medium'};
        }
    }, [isSmallBoard, aiDifficulty]);

    const opponentLabel = 'the AI';

    function configure(aiPlayers: (1 | 2)[], options?: ConfigureOptions) {
        options = options || {'destination': !sawTutorial ? 'TUTORIAL' : 'GAME'};
        setAiPlayers(aiPlayers);
        setPage(options.destination);
        if (options.destination === 'TUTORIAL') {
            setSawTutorial(true);
        }
        setBoard(new Board(boardSize));
    }

    useEffect(() => {
        if (board.filled === 0 || board.isGameOver()) {
            clearInProgressGame();
            return;
        }
        // Keep an unfinished freeplay game while visiting the start screen or puzzles.
        if (page !== 'GAME') return;
        saveInProgressGame(board, {
            aiPlayers,
            playerName,
            selectedModelId: aiDifficulty,
            useBookOpponent: true,
            allowUndo,
            showHints,
            showHintValues: numericOverlay === 'margins',
            showCellPoints: numericOverlay === 'cellpoints',
            showSelfHarm: numericOverlay === 'selfharm',
        });
    }, [board, page, aiPlayers, playerName, aiDifficulty, allowUndo, showHints, numericOverlay]);

    // Record games where a human beats the model, to help find model weaknesses.
    // Guarded by board identity so each finished game is submitted at most once.
    const submittedBoard = useRef<Board | null>(null);
    useEffect(() => {
        if (page !== 'GAME' || opponent.kind !== 'model' || aiPlayers.length !== 1) {
            return;
        }
        if (!board.isGameOver() || submittedBoard.current === board) {
            return;
        }
        const modelPlayer = aiPlayers[0];
        const {player1, player2} = board.scores();
        const modelScore = modelPlayer === 1 ? player1 : player2;
        const humanScore = modelPlayer === 1 ? player2 : player1;
        if (humanScore > modelScore) {
            submittedBoard.current = board;
            submitLoss(buildGameRecord(board, opponent.model.id, opponent.model.name, modelPlayer));
        }
    }, [board, page, opponent, aiPlayers]);

    const derivedPlayerNames = useMemo((): [string, string] => {
        const opponentName = opponent.kind === 'model' ? opponent.model.name : opponent.name;
        const botName = `${opponentName} Bot`;
        if (aiPlayers.length === 0) {
            return [playerName, `${playerName}'s Friend`];
        }
        if (aiPlayers.length === 2) {
            return [`${botName} 1`, `${botName} 2`];
        }
        if (aiPlayers.includes(1)) {
            return [botName, playerName];
        }
        return [playerName, botName];
    }, [aiPlayers, playerName, opponent]);

    return <div className="game-container">
        {showUpdatePrompt && (
            <div className="update-banner" role="status">
                <span>A new version is available.</span>
                <button onClick={() => void updateServiceWorker()}>Reload</button>
            </div>
        )}
        <h1>Black Hole</h1>
        {page === 'START' ? (
            <section className="start-screen" aria-label="Choose a game mode">
                <p>How would you like to play?</p>
                <button className="mode-choice" aria-label="Puzzles" onClick={() => setPage('PUZZLES')}>
                    <span>Puzzles</span>
                    <small>Solve short endgames. Aim for three stars.</small>
                </button>
                <button className="mode-choice" aria-label="Freeplay" onClick={() => setPage('SETUP')}>
                    <span>Freeplay</span>
                    <small>Play a full game, your way.</small>
                </button>
            </section>
        ) : page === 'PUZZLES' ? <PuzzleMode onExit={() => setPage('START')} /> : page === 'GAME' ? (
            <>
                <section id="center">
                    <BlackHoleGame board={board} setBoard={setBoard} playerNames={derivedPlayerNames}
                                   showUndoButton={allowUndo && aiPlayers.length < 2}
                                   humanPlayer={aiPlayers.length === 1 ? (aiPlayers[0] === 1 ? 2 : 1) : undefined}
                                   hints={hints}
                                   hintsPending={hintsPending}
                                   numericOverlay={numericOverlay}
                                   canPlay={canPlay}
                    />
                </section>
                <section id="center">
                    <ModelLoader
                        board={board}
                        setBoard={setBoard}
                        players={aiPlayers}
                        opponent={opponent}
                        solverLimits={{
                            winSeconds: 10,
                            drawSeconds: 20,
                            limitSeconds: 30
                        }}
                    />
                </section>
                <section id="center">
                    <button onClick={() => setPage('SETUP')}>Change Settings</button>
                </section>
            </>
        ) : page === 'SETUP' ?
            (
                <section id="center">
                    <button className="back-to-start" onClick={() => setPage('START')}>Back to start</button>
                    <h2>Freeplay setup</h2>
                    {board.filled > 0 && !board.isGameOver() &&
                        <button onClick={() => { setBoardSize(board.rows); setPage('GAME'); }}>Resume game</button>}
                    <p className="data-notice">
                        When you beat the AI, we save the game's moves (no personal info) to help improve it.
                    </p>
                    <div className="setup-option">
                        <label htmlFor="playerName">What should I call you?</label>
                        <input id="playerName" type="text" value={playerName}
                               onChange={(e) => {
                                   const value = e.target.value;
                                   setPlayerName(value);
                                   if (!cheatsUnlocked && value.trim().toUpperCase() === 'XYZZY') {
                                       unlockCheats();
                                   }
                               }}/>
                    </div>
                    <div className="setup-option">
                        <h3>Difficulty</h3>
                        <div className="button-group">
                            {isSmallBoard ? (
                                <button className="selected">
                                    Perfect AI
                                </button>
                            ) : (
                                ((['easy', 'heuristic', 'medium', 'hard', 'nightmare', 'mcts'] as const).map(diff => (
                                    <button
                                        key={diff}
                                        className={aiDifficulty === diff ? "selected" : ""}
                                        onClick={() => setAiDifficulty(diff)}
                                    >
                                        {diff === 'mcts' ? 'Singularity' : diff.charAt(0).toUpperCase() + diff.slice(1)}
                                    </button>
                                )))
                            )}
                        </div>
                    </div>
                    <div className="setup-option">
                        <h3>Game Mode</h3>
                        <div className="button-group">
                            <button onClick={() => configure([])}>Two-Player Game</button>
                            <button onClick={() => configure([2])}>Play {opponentLabel} (You're Player 1)</button>
                            <button onClick={() => configure([1])}>Play {opponentLabel} (You're Player 2)</button>
                            <button onClick={() => configure([1, 2], {'destination': 'GAME'})}>Watch {opponentLabel} Play
                                Itself
                            </button>
                        </div>
                    </div>
                    <div className="setup-option">
                        <h3>Board Size</h3>
                        <div className="button-group">
                            <button className={!isSmallBoard ? "selected" : ""}
                                    onClick={() => setBoardSize(DEFAULT_BOARD_ROWS)}
                            >Standard <small>({DEFAULT_BOARD_ROWS}-row)</small></button>
                            <button className={isSmallBoard ? "selected" : ""}
                                    onClick={() => setBoardSize(SMALL_BOARD_ROWS)}
                            >Small <small>({SMALL_BOARD_ROWS}-row)</small></button>
                        </div>
                    </div>

                    {cheatsUnlocked && (
                        <div className="setup-option">
                            <h3>Cheats</h3>

                            <div className="cheat-option">
                                <h4>Undo</h4>
                                <div className="button-group">
                                    <button className={allowUndo ? "selected" : ""}
                                            onClick={() => setAllowUndo(true)}
                                    >Undo On</button>
                                    <button className={!allowUndo ? "selected" : ""}
                                            onClick={() => setAllowUndo(false)}
                                    >Undo Off</button>
                                </div>
                            </div>

                            <div className="cheat-option">
                                <h4>Solver Hints</h4>
                                <div className="button-group">
                                    <button className={!showHints ? "selected" : ""}
                                            onClick={() => setShowHints(false)}
                                    >Off</button>
                                    <button className={showHints ? "selected" : ""}
                                            onClick={() => setShowHints(true)}
                                    >W/D/L</button>
                                </div>
                            </div>

                            <div className="cheat-option">
                                <h4>Numeric Overlay</h4>
                                <div className="button-group">
                                    <button className={numericOverlay === 'off' ? "selected" : ""}
                                            onClick={() => setNumericOverlay('off')}
                                    >Off</button>
                                    <button className={numericOverlay === 'margins' ? "selected" : ""}
                                            onClick={() => {
                                                setNumericOverlay('margins');
                                                setShowHints(true);
                                            }}
                                    >Margins</button>
                                    <button className={numericOverlay === 'cellpoints' ? "selected" : ""}
                                            onClick={() => setNumericOverlay('cellpoints')}
                                    >Cell Points</button>
                                    <button className={numericOverlay === 'selfharm' ? "selected" : ""}
                                            onClick={() => setNumericOverlay('selfharm')}
                                    >Self-Harm</button>
                                </div>
                            </div>

                            <p className="data-notice">
                                Hints mark each cell <strong>W</strong>/<strong>D</strong>/<strong>L</strong> for
                                win/draw/loss under perfect play in the late game. Margins shows the perfect-play point spread (requires hints). Cell Points shows the net piece value surrounding each empty cell. Self-Harm shows how much placing there constrains your opponent's pieces.
                            </p>
                        </div>
                    )}
                </section>
            ) : (
                <Tutorial onFinish={() => setPage('GAME')}/>
            )}
    </div>
}

export default App
