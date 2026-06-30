import {useEffect, useMemo, useRef, useState} from 'react'
import {useRegisterSW} from 'virtual:pwa-register/react'
import './App.css'
import BlackHoleGame from "./BlackHole.tsx";
import {Board, DEFAULT_BOARD_ROWS} from './black_hole_game';
import {ModelLoader} from "./ModelLoader";
import Tutorial from "./Tutorial";
import {type ModelDetails, type Opponent, MODELS} from "./modelService";
import {buildGameRecord, submitLoss} from "./telemetry";
import {useSolverHints} from "./useSolverHints";
import {clearInProgressGame, loadInProgressGame, saveInProgressGame} from "./gamePersistence";

type Page = 'SETUP' | 'TUTORIAL' | 'GAME';

type ConfigureOptions = { 'destination': Page };

const SMALL_BOARD_ROWS = 5;

function App() {
    const [restoredGame] = useState(loadInProgressGame);
    const defaultModel = MODELS.find(m => m.difficulty === 'experimental') || MODELS[0];
    const restoredModel = MODELS.find(model => model.id === restoredGame?.selectedModelId);
    const [boardSize, setBoardSize] = useState<number>(restoredGame?.board.rows ?? DEFAULT_BOARD_ROWS);
    const [board, setBoard] = useState(() => restoredGame?.board ?? new Board(DEFAULT_BOARD_ROWS));
    const [page, setPage] = useState<Page>(restoredGame ? 'GAME' : 'SETUP');
    const [aiPlayers, setAiPlayers] = useState<(1 | 2)[]>(restoredGame?.aiPlayers ?? [2]);
    const [playerName, setPlayerName] = useState(restoredGame?.playerName ?? 'Player');
    const [sawTutorial, setSawTutorial] = useState(Boolean(restoredGame));
    const [selectedModel, setSelectedModel] = useState<ModelDetails>(restoredModel ?? defaultModel);
    const [useBookOpponent, setUseBookOpponent] = useState(restoredGame?.useBookOpponent ?? false);
    const [allowUndo, setAllowUndo] = useState(restoredGame?.allowUndo ?? false);
    const [showHints, setShowHints] = useState(restoredGame?.showHints ?? false);
    const [showHintValues, setShowHintValues] = useState(restoredGame?.showHintValues ?? false);

    const {
        needRefresh: [needRefresh],
        updateServiceWorker,
    } = useRegisterSW();

    const isSmallBoard = boardSize === SMALL_BOARD_ROWS;
    const showUpdatePrompt = needRefresh && (page !== 'GAME' || board.isGameOver());

    // Solver hints are a cheat for the human: only compute them on a human's
    // turn (never while the AI is thinking or when watching the AI play itself).
    const sideToMove = board.nextMove() > 0 ? 1 : 2;
    const humanToMove = page === 'GAME' && !aiPlayers.includes(sideToMove);
    const canPlay = humanToMove && !board.isGameOver();
    const {hints, pending: hintsPending} = useSolverHints(board, showHints && humanToMove);

    // On the small board the trained models don't apply; use the perfect solver.
    const opponent = useMemo<Opponent>(() => (
        isSmallBoard
            ? {kind: 'solver', name: 'Perfect Solver'}
            : useBookOpponent
                ? {kind: 'book-random', name: 'Opening Book'}
                : {kind: 'model', model: selectedModel}
    ), [isSmallBoard, selectedModel, useBookOpponent]);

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
        if (page !== 'GAME' || board.filled === 0 || board.isGameOver()) {
            clearInProgressGame();
            return;
        }
        saveInProgressGame(board, {
            aiPlayers,
            playerName,
            selectedModelId: selectedModel.id,
            useBookOpponent,
            allowUndo,
            showHints,
            showHintValues,
        });
    }, [board, page, aiPlayers, playerName, selectedModel, useBookOpponent, allowUndo, showHints, showHintValues]);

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
        if (aiPlayers.length === 0) {
            return [playerName, `${playerName}'s Friend`];
        }
        if (aiPlayers.length === 2) {
            return ['Bot 1', 'Bot 2'];
        }
        if (aiPlayers.includes(1)) {
            return ['Bot', playerName];
        }
        return [playerName, 'Bot'];
    }, [aiPlayers, playerName]);

    return <div className="game-container">
        {showUpdatePrompt && (
            <div className="update-banner" role="status">
                <span>A new version is available.</span>
                <button onClick={() => void updateServiceWorker()}>Reload</button>
            </div>
        )}
        <h1>Black Hole</h1>
        {page === 'GAME' ? (
            <>
                <section id="center">
                    <BlackHoleGame board={board} setBoard={setBoard} playerNames={derivedPlayerNames}
                                   showUndoButton={allowUndo && aiPlayers.length < 2}
                                   humanPlayer={aiPlayers.length === 1 ? (aiPlayers[0] === 1 ? 2 : 1) : undefined}
                                   hints={hints}
                                   hintsPending={hintsPending}
                                   showHintValues={showHintValues}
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
                    <h2>Set Up</h2>
                    <p className="data-notice">
                        When you beat the AI, we save the game's moves (no personal info) to help improve it.
                    </p>
                    <div className="setup-option">
                        <label htmlFor="playerName">What should I call you?</label>
                        <input id="playerName" type="text" value={playerName}
                               onChange={(e) => setPlayerName(e.target.value)}/>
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
                        <h3>AI Version</h3>
                        <div className="button-group">
                            {isSmallBoard ? (
                                <button className="selected">
                                    Perfect AI
                                </button>
                            ) : (
                                <>
                                    <button
                                        className={useBookOpponent ? "selected" : ""}
                                        onClick={() => setUseBookOpponent(true)}
                                    >
                                        Opening Book
                                        <small>(partial)</small>
                                    </button>
                                    {MODELS.map(model => (
                                        <button
                                            key={model.id}
                                            className={!useBookOpponent && selectedModel.id === model.id ? "selected" : ""}
                                            onClick={() => {
                                                setUseBookOpponent(false);
                                                setSelectedModel(model);
                                            }}
                                        >
                                            {model.difficulty.charAt(0).toUpperCase() + model.difficulty.slice(1)}
                                            <small>({model.name})</small>
                                        </button>
                                    ))}
                                </>
                            )}
                        </div>
                    </div>

                    <div className="setup-option">
                        <h3>Cheats</h3>
                        <div className="button-group">
                            <button className={allowUndo ? "selected" : ""}
                                    onClick={() => setAllowUndo(true)}
                                    >Undo On</button>
                            <button className={!allowUndo ? "selected" : ""}
                                    onClick={() => setAllowUndo(false)}
                            >Undo Off</button>
                        </div>
                        <div className="button-group">
                            <button className={showHints ? "selected" : ""}
                                    onClick={() => setShowHints(true)}
                            >Hints On</button>
                            <button className={!showHints ? "selected" : ""}
                                    onClick={() => setShowHints(false)}
                            >Hints Off</button>
                        </div>
                        {showHints && (
                            <div className="button-group">
                                <button className={showHintValues ? "selected" : ""}
                                        onClick={() => setShowHintValues(true)}
                                >Margins On</button>
                                <button className={!showHintValues ? "selected" : ""}
                                        onClick={() => setShowHintValues(false)}
                                >Margins Off</button>
                            </div>
                        )}
                        <p className="data-notice">
                            Hints mark each cell <strong>W</strong>/<strong>D</strong>/<strong>L</strong> for
                            win/draw/loss under perfect play. They appear in the late game (the endgame on the
                            standard board), where the solver is fast enough. Turn on margins to also show the
                            winning/losing point spread under each <strong>W</strong>/<strong>L</strong>.
                        </p>
                    </div>
                </section>
            ) : (
                <Tutorial onFinish={() => setPage('GAME')}/>
            )}
    </div>
}

export default App
