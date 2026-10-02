import { useState } from 'react';
import { Board } from './black_hole_game';
import BoardView from './BoardView';
import './Tutorial.css';

// A legal, reproducible game: Orange has the final 10 and two choices.
const OPENING: [number, number][] = [[5,3],[4,0],[4,2],[3,0],[5,5],[5,4],[3,1],[3,2],[3,3],[5,1],[1,1],[1,0],[2,1],[4,1],[0,0],[2,2],[5,0],[4,3],[4,4]];
function lessonBoard() {
    return OPENING.reduce((board, [row, col]) => board.play(row, col), new Board());
}

export default function Tutorial({ onFinish }: { onFinish: () => void }) {
    const [board, setBoard] = useState(lessonBoard);
    const [choice, setChoice] = useState<[number, number] | null>(null);
    const [ready, setReady] = useState(false);
    const over = board.isGameOver();
    const scores = board.scores();
    const margin = scores.player2 - scores.player1;

    function choose(row: number, col: number) {
        if (over || board.at(row, col) !== 0) return;
        setChoice([row, col]);
        setBoard(board.play(row, col));
    }

    return <section className="tutorial" aria-label="Learn Black Hole">
        <div className="tutorial-heading">
            <span className="tutorial-eyebrow">Learn by playing</span>
            <h2>{ready ? 'Now play from the beginning' : over ? 'One space changes everything' : 'Start with the last move'}</h2>
            <p>{ready ? 'You and your opponent each have the numbers 1 through 10.' : over
                ? 'The empty space becomes the black hole. It swallows every piece touching it.'
                : 'You are Orange. Place your final 10 in either empty space. The other becomes the black hole.'}</p>
        </div>
        <BoardView board={board} canPlay={!over && !ready} onCellClick={choose} />
        <div className="tutorial-explanation" role="status" aria-live="polite">
            {ready ? <>
                <h3>Twenty pieces. One empty space.</h3>
                <p>Blue goes first. Take turns placing 1, then 2, all the way to 10, in any empty space.</p>
                <p>The last empty space swallows its neighbors. Whoever keeps more points wins. Keep your big numbers out of its reach!</p>
            </> : over ? <>
                <h3>{margin > 0 ? `You win by ${margin}!` : margin < 0 ? `Blue wins by ${-margin}` : 'A draw!'}</h3>
                <div className="tutorial-totals">
                    <p className="tutorial-blue"><strong>Blue</strong><span>Lost {55 - scores.player1} · kept {scores.player1}</span></p>
                    <p className="tutorial-orange"><strong>You · Orange</strong><span>Lost {55 - scores.player2} · kept {scores.player2}</span></p>
                </div>
                <p>Both players start with 55 points in their pieces. Losing fewer points means keeping more.</p>
            </> : <p><span className="tutorial-next-piece" aria-hidden="true">10</span> Tap an empty space to see what happens.</p>}
        </div>
        <div className="tutorial-actions">
            {ready ? <button className="primary" onClick={onFinish}>Play my first game</button> : over ? <>
                <button className="primary" onClick={() => setReady(true)}>How a full game works</button>
                <button className="secondary" onClick={() => {
                    const other: [number, number] = choice?.[0] === 5 ? [2, 0] : [5, 2];
                    setChoice(other); setBoard(lessonBoard().play(...other));
                }}>Try the other space</button>
                <button className="text-button" onClick={() => { setBoard(lessonBoard()); setChoice(null); }}>Choose again</button>
            </> : <button className="secondary" onClick={onFinish}>Skip to game</button>}
        </div>
    </section>;
}
