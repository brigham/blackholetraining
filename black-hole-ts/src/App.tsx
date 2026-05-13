import React, {useMemo, useState} from 'react'
import './App.css'
import BlackHoleGame from "./BlackHole.tsx";
import {Board} from './black_hole_game';
import {ModelLoader} from "./ModelLoader";
import Tutorial from "./Tutorial";

type Page = 'SETUP' | 'TUTORIAL' | 'GAME';

type ConfigureOptions = { 'destination': Page };

function App() {
    const [board, setBoard] = useState(new Board());
    const [page, setPage] = useState<Page>('SETUP');
    const [aiPlayers, setAiPlayers] = useState<(1 | 2)[]>([2]);
    const [playerName, setPlayerName] = useState('Player');
    const [sawTutorial, setSawTutorial] = useState(false);

    function configure(aiPlayers: (1 | 2)[], options?: ConfigureOptions) {
        options = options || {'destination': !sawTutorial ? 'TUTORIAL' : 'GAME'};
        setAiPlayers(aiPlayers);
        setPage(options.destination);
        if (options.destination === 'TUTORIAL') {
            setSawTutorial(true);
        }
        setBoard(new Board());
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
                    <BlackHoleGame board={board} setBoard={setBoard} playerNames={derivedPlayerNames}/>
                </section>
                <section id="center">
                    <ModelLoader board={board} setBoard={setBoard} players={aiPlayers}/>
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
                        <h3>Game Mode</h3>
                        <div className="button-group">
                            <button onClick={() => configure([])}>Two-Player Game</button>
                            <button onClick={() => configure([2])}>Play the AI (You're Player 1)</button>
                            <button onClick={() => configure([1])}>Play the AI (You're Player 2)</button>
                            <button onClick={() => configure([1, 2], {'destination': 'GAME'})}>Watch the AI Play
                                Itself
                            </button>
                        </div>
                    </div>
                </section>
            ) : (
                <Tutorial onFinish={() => setPage('GAME')}/>
            )}
    </div>
}

export default App
