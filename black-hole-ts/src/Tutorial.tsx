import React, {useEffect, useRef, useState} from "react";
import {Board} from "./black_hole_game.ts";
import BoardView from "./BoardView.tsx";

type TutorialStep = 'INTRO' | 'MAIN_GAME' | 'TWO_SPOTS_LEFT' | 'BLACK_HOLE' | 'SCORE' | 'DONE';

const STEP_ORDER: TutorialStep[] = [
    'INTRO', 'MAIN_GAME', 'TWO_SPOTS_LEFT', 'BLACK_HOLE', 'SCORE', 'DONE'
];

interface TutorialProps {
    onFinish: () => void;
}

interface StepParagraphProps {
    step: TutorialStep;
    currentStep: TutorialStep;
    children: React.ReactNode;
}

function StepParagraph({step, currentStep, children}: StepParagraphProps) {
    const show = STEP_ORDER.indexOf(currentStep) >= STEP_ORDER.indexOf(step);

    return (
        <div style={{
            display: 'grid',
            gridTemplateRows: show ? '1fr' : '0fr',
            transition: 'grid-template-rows 0.5s ease-in-out'
        }}>
            <div style={{overflow: 'hidden', minHeight: 0}}>
                <p style={{
                    opacity: show ? 1 : 0,
                    transition: 'opacity 0.4s ease-in-out',
                    transitionDelay: show ? '0.2s' : '0s',
                    marginTop: 0,
                    marginBottom: '8px'
                }}>
                    {children}
                </p>
            </div>
        </div>
    );
}

export default function Tutorial({onFinish}: TutorialProps) {
    const [board, setBoard] = useState(new Board());
    const [step, setStep] = useState<TutorialStep>('INTRO');
    const [tutorialPlaying, setTutorialPlaying] = useState(false);
    const nextRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        const stepFunctions = new Map<TutorialStep, Function>();

        function pickUnfilledCell(myBoard: Board) {
            let unfilledCells: [number, number][] = [];
            for (let row = 0; row < 6; row++) {
                for (let col = 0; col <= row; col++) {
                    if (myBoard.at(row, col) === 0) {
                        unfilledCells.push([row, col]);
                    }
                }
            }
            const [row, col] = unfilledCells[Math.floor(Math.random() * unfilledCells.length)];
            return {row, col};
        }

        stepFunctions.set('INTRO', async () => {

        });
        stepFunctions.set('MAIN_GAME', async () => {
            let myBoard = board;
            // Play randomly until only two spots remain (the player may have
            // already played the first move themselves during INTRO).
            while (myBoard.filled < 19) {
                const {row, col} = pickUnfilledCell(myBoard);
                myBoard = myBoard.play(row, col);
                setBoard(myBoard);
                // Speed up play as we go on.
                const i = myBoard.filled;
                let delay: number = 750;
                if (i > 4) {
                    delay = 250;
                }
                if (i > 8) {
                    delay = 150;
                }
                if (i > 12) {
                    delay = 150 - (i - 12) * 10;
                }
                // If the user skipped the step, don't delay.
                if (step === 'MAIN_GAME') {
                    await new Promise(resolve => setTimeout(resolve, delay));
                }
            }
            advance();
        });

        stepFunctions.set('TWO_SPOTS_LEFT', async () => {
        });
        stepFunctions.set('BLACK_HOLE', async () => {
            // The user was supposed to pick a cell, but we might have to do it!
            if (!board.isGameOver()) {
                let myBoard = board;
                const {row, col} = pickUnfilledCell(myBoard);
                myBoard = myBoard.play(row, col);
                setBoard(myBoard);
            }
        });
        stepFunctions.set('SCORE', async () => {

        });
        stepFunctions.set('DONE', async () => {

        });
        const stepFunction = stepFunctions.get(step);
        if (stepFunction) {
            setTutorialPlaying(true);
            stepFunction().then(() => {
                setTutorialPlaying(false);
            });
        }
        return () => {
            setTutorialPlaying(false);
        };
    }, [step]);


    function advance() {
        switch (step) {
            case 'INTRO':
                setStep('MAIN_GAME');
                break;
            case 'MAIN_GAME':
                setStep('TWO_SPOTS_LEFT');
                break;
            case 'TWO_SPOTS_LEFT':
                setStep('BLACK_HOLE');
                break;
            case 'BLACK_HOLE':
                setStep('SCORE');
                break;
            case 'SCORE':
                setStep('DONE');
                break;
            case 'DONE':
                onFinish();
                break;
        }
        if (nextRef.current !== null) {
            nextRef.current.scrollIntoView({behavior: 'smooth'});
        }
    }

    const showScore = step === 'SCORE' || step === 'DONE';

    function pickACell(row: number, col: number) {
        if (step === 'INTRO') {
            // The player's first tap plays the opening move, then we kick off
            // the random demo play.
            setBoard(board.play(row, col));
            setStep('MAIN_GAME');
        } else if (step === 'TWO_SPOTS_LEFT') {
            setBoard(board.play(row, col));
            advance();
        }
    }

    return <section id="center">
        <h2>Rules</h2>

        <div style={{position: 'relative'}}>
            <div style={{
                opacity: showScore ? 0.2 : 1,
                transition: 'opacity 0.5s ease-in-out',
                pointerEvents: showScore ? 'none' : 'auto'
            }}>
                <BoardView board={board} onCellClick={pickACell}/>
            </div>
            <div className="scores" style={{
                position: 'absolute',
                top: '50%',
                left: '50%',
                transform: 'translate(-50%, -50%)',
                opacity: showScore ? 1 : 0,
                transition: 'opacity 0.5s ease-in-out',
                pointerEvents: showScore ? 'auto' : 'none',
                textAlign: 'center',
                background: 'var(--bg)',
                padding: '16px 32px',
                borderRadius: '12px',
                boxShadow: showScore ? 'var(--shadow)' : 'none',
            }}>
                <p>Red Player: {board.scores().player1}</p>
                <p>Blue Player: {board.scores().player2}</p>
            </div>
        </div>

        <div className="tutorial-steps-container">
            <StepParagraph step="INTRO" currentStep={step}>
                This is the board. There are 21 spaces. By the end of the game all but one will be filled.
            </StepParagraph>
            <StepParagraph step="MAIN_GAME" currentStep={step}>
                Players take turns playing the numbers 1 through 10 (in order) to any empty spot.
            </StepParagraph>
            <StepParagraph step="TWO_SPOTS_LEFT" currentStep={step}>
                After all numbers are played, there will be one empty spot left!
            </StepParagraph>
            <StepParagraph step="BLACK_HOLE" currentStep={step}>
                This is the Black Hole. Its powerful gravity pulls in all the spots next to it.
            </StepParagraph>
            <StepParagraph step="SCORE" currentStep={step}>
                The players lose those points. Whoever has the most points left wins!
            </StepParagraph>
        </div>

        <div className="button-group">
            {step === 'INTRO' &&
                <p><b>Tap any spot to make the first move!</b></p>}
            {step === 'TWO_SPOTS_LEFT' &&
                <p><b>Pick the last cell and finish the game!</b></p>}
            <button onClick={advance}
                    ref={nextRef}
                    disabled={tutorialPlaying}
            >{step == 'DONE' ? 'Start Game' : step === 'TWO_SPOTS_LEFT' ? 'Pick for Me' : 'Next'}</button>

            {step !== 'DONE' ?
                (<button onClick={onFinish}>Skip to Game</button>) : null}
        </div>
    </section>
}