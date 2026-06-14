import {useMemo, useState} from 'react'
import './App.css'
import BlackHoleGame from "./BlackHole.tsx";
import {Board, DEFAULT_BOARD_ROWS} from './black_hole_game';
import {ModelLoader} from "./ModelLoader";
import Tutorial from "./Tutorial";
import {type ModelDetails, type Opponent, MODELS} from "./modelService";

type Page = 'SETUP' | 'TUTORIAL' | 'GAME';

type ConfigureOptions = { 'destination': Page };

const SMALL_BOARD_ROWS = 5;

function App() {
    const [boardSize, setBoardSize] = useState<number>(DEFAULT_BOARD_ROWS);
    const [board, setBoard] = useState(() => new Board(DEFAULT_BOARD_ROWS));
    const [page, setPage] = useState<Page>('SETUP');
    const [aiPlayers, setAiPlayers] = useState<(1 | 2)[]>([2]);
    const [playerName, setPlayerName] = useState('Player');
    const [sawTutorial, setSawTutorial] = useState(false);
    const [selectedModel, setSelectedModel] = useState<ModelDetails>(MODELS.find(m => m.difficulty === 'medium') || MODELS[0]);
    const [allowUndo, setAllowUndo] = useState(false);

    const isSmallBoard = boardSize === SMALL_BOARD_ROWS;

    // On the small board the trained models don't apply; use the perfect solver.
    const opponent = useMemo<Opponent>(() => (
        isSmallBoard
            ? {kind: 'solver', name: 'Perfect Solver'}
            : {kind: 'model', model: selectedModel}
    ), [isSmallBoard, selectedModel]);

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
        <h1>Black Hole</h1>
        {page === 'GAME' ? (
            <>
                <section id="center">
                    <BlackHoleGame board={board} setBoard={setBoard} playerNames={derivedPlayerNames}
                                   showUndoButton={allowUndo && aiPlayers.length < 2}
                    />
                </section>
                <section id="center">
                    <ModelLoader board={board} setBoard={setBoard} players={aiPlayers} opponent={opponent}/>
                </section>
                <section id="center">
                    <button onClick={() => setPage('SETUP')}>Change Settings</button>
                </section>
            </>
        ) : page === 'SETUP' ?
            (
                <section id="center">
                    <h2>Set Up</h2>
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
                                MODELS.map(model => (
                                    <button
                                        key={model.path}
                                        className={selectedModel.path === model.path ? "selected" : ""}
                                        onClick={() => setSelectedModel(model)}
                                    >
                                        {model.difficulty.charAt(0).toUpperCase() + model.difficulty.slice(1)}
                                        <small>({model.name})</small>
                                    </button>
                                ))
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
                    </div>
                </section>
            ) : (
                <Tutorial onFinish={() => setPage('GAME')}/>
            )}
    </div>
}

export default App
