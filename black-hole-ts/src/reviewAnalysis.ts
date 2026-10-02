import { Board } from '@brigh-am/black-hole-board/game';
import { coachingMoment } from './coaching.ts';
import type { CoachingMoment, CoachingMove } from './coaching.ts';
import { encodeBoard } from './shareLinks.ts';

export type ReviewDecision = {
    moveNumber: number;
    state: 'queued' | 'running' | 'complete' | 'unavailable';
    moment?: CoachingMoment;
};
export type ReviewProgress = {
    phase: 'book' | 'live' | 'complete';
    decisions: ReviewDecision[];
};
export type MistakeKind = 'lost-win' | 'lost-draw' | 'margin';

export function mistakeKind(moment: CoachingMoment): MistakeKind | null {
    if (moment.loss === 0) return null;
    const sign = moment.player === 1 ? 1 : -1;
    const best = moment.best.score * sign;
    const played = moment.played.score * sign;
    return best > 0 && played <= 0 ? 'lost-win' : best === 0 && played < 0 ? 'lost-draw' : 'margin';
}

export function mistakeLabel(moment: CoachingMoment): string {
    const kind = mistakeKind(moment);
    return kind === 'lost-win' ? 'Lost a winning position' : kind === 'lost-draw' ? 'Missed a draw'
        : kind === 'margin' ? `Lost ${moment.loss} ${moment.loss === 1 ? 'point' : 'points'} of final margin` : 'An optimal move';
}

/** Reconstruct once: scrubbing is an array lookup, never a solve or repeated undo. */
export function reviewTimeline(finalBoard: Board): Board[] {
    encodeBoard(finalBoard); // Validate chronology, including unfinished games.
    const positions: Board[] = [finalBoard];
    while (positions[0].filled > 0) positions.unshift(positions[0].undoMove());
    return positions;
}

type ReviewSources = {
    depth: { minPly: number; maxPly: number } | null;
    book: (board: Board) => Promise<CoachingMove[] | null>;
    evaluate: (board: Board) => Promise<CoachingMove[]>;
    cache: Map<string, CoachingMove[]>;
};
type ReviewOptions = {
    signal?: AbortSignal;
    onUpdate: (progress: ReviewProgress) => void;
};

/** Book pass first, then one exact search at a time in reverse chronology. */
export async function analyzeReview(positions: readonly Board[], sources: ReviewSources, options: ReviewOptions): Promise<void> {
    const decisions: ReviewDecision[] = positions.slice(1).map(board => ({ moveNumber: board.filled, state: 'queued' }));
    const checkAbort = () => {
        if (options.signal?.aborted) throw new DOMException('Review cancelled', 'AbortError');
    };
    const publish = (phase: ReviewProgress['phase']) => {
        checkAbort();
        options.onUpdate({ phase, decisions: decisions.map(decision => ({ ...decision })) });
    };
    const accept = (index: number, scores: CoachingMove[] | null) => {
        if (!scores) return false;
        const before = positions[index];
        const after = positions[index + 1];
        let row = -1, col = -1;
        for (let r = 0; r < before.rows; r++) {
            for (let c = 0; c <= r; c++) {
                if (before.at(r, c) !== after.at(r, c)) { row = r; col = c; }
            }
        }
        const moment = coachingMoment(before, row, col, scores);
        if (!moment) return false;
        decisions[index] = { moveNumber: index + 1, state: 'complete', moment };
        const key = encodeBoard(before);
        sources.cache.set(key, moment.moves);
        // Bound retained analysis while preserving the most recently reviewed game.
        if (sources.cache.size > 256) sources.cache.delete(sources.cache.keys().next().value!);
        return true;
    };
    checkAbort();
    decisions.forEach((_, index) => accept(index, sources.cache.get(encodeBoard(positions[index])) ?? null));
    publish('book');
    for (let index = 0; index < decisions.length; index++) {
        checkAbort();
        const board = positions[index];
        const covered = board.rows === 5 || (sources.depth !== null && board.filled >= sources.depth.minPly && board.filled <= sources.depth.maxPly);
        if (decisions[index].state === 'complete' || !covered) continue;
        decisions[index].state = 'running';
        publish('book');
        try {
            const scores = await sources.book(board);
            checkAbort();
            if (!accept(index, scores)) decisions[index].state = 'queued';
        } catch {
            checkAbort();
            decisions[index].state = 'queued';
        }
        publish('book');
    }
    for (let index = decisions.length - 1; index >= 0; index--) {
        checkAbort();
        if (decisions[index].state === 'complete') continue;
        const board = positions[index];
        // Without the opening book, an early standard-board solve is impractical.
        if (board.rows === 6 && board.cellCount - board.filled > 16) {
            decisions[index].state = 'unavailable';
            publish('live');
            continue;
        }
        decisions[index].state = 'running';
        publish('live');
        try {
            const scores = await sources.evaluate(board);
            checkAbort();
            if (!accept(index, scores)) decisions[index].state = 'unavailable';
        } catch {
            checkAbort();
            decisions[index].state = 'unavailable';
        }
        publish('live');
    }
    publish('complete');
}
