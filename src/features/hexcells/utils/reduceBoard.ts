import { CellState, CellType, CountType } from '../types/CellState';
import { DeductionLevel, SolvableBoard, SolveResult, solveBoard } from './solveBoard';
import type { Random } from 'src/utils/random';

export interface ReductionOptions {
    random: Random;

    /** Never leave a puzzle that needs deductions harder than this. */
    maxLevel: DeductionLevel;

    /** Never leave a puzzle whose difficulty score is above this. */
    maxScore?: number;

    /** Most of the empty cells that may show a ? rather than a number, as a fraction of all empty cells. */
    maxUnknownFraction: number;

    /**
     * How many possible removals to compare before taking the one that leaves the hardest puzzle.
     * 1 just takes them in a random order. Higher values give harder puzzles, but take longer.
     */
    lookahead?: number;
}

type Removal = (board: SolvableBoard) => SolvableBoard | null;

function copyBoard(board: SolvableBoard): SolvableBoard {
    return {
        columns: board.columns,
        cells: [...board.cells],
        underlying: [...board.underlying],
    };
}

/** Hide a clue the player would otherwise see from the start. Row and radius clues are removed altogether. */
function hideInitialClue(index: number): Removal {
    return board => {
        const cell = board.cells[index];
        if (!cell || cell.type === CellType.Obscured) {
            return null;
        }

        const result = copyBoard(board);

        if (cell.type === CellType.RowClue || cell.type === CellType.RadiusClue) {
            result.cells[index] = null;
            result.underlying[index] = null;
        }
        else {
            result.cells[index] = { type: CellType.Obscured };
        }

        return result;
    };
}

/** Make an empty cell show a ? instead of a number, once revealed. */
function replaceWithUnknown(index: number): Removal {
    return board => {
        if (board.underlying[index]?.type !== CellType.AdjacentClue || board.cells[index]?.type !== CellType.Obscured) {
            return null;
        }

        const result = copyBoard(board);
        result.underlying[index] = { type: CellType.Unknown };
        return result;
    };
}

/** Remove the {contiguous} or -split- marking from a clue. */
function removeCountType(index: number): Removal {
    return board => {
        const underlying = board.underlying[index];
        if (!underlying || !('countType' in underlying) || underlying.countType === CountType.Normal) {
            return null;
        }

        const result = copyBoard(board);
        const plain = { ...underlying, countType: CountType.Normal } as CellState;
        result.underlying[index] = plain;

        if (board.cells[index]?.type !== CellType.Obscured) {
            result.cells[index] = plain;
        }

        return result;
    };
}

function countUnknownFraction(board: SolvableBoard) {
    let numEmpty = 0;
    let numUnknown = 0;

    for (const cell of board.underlying) {
        if (cell?.type === CellType.AdjacentClue) {
            numEmpty++;
        }
        else if (cell?.type === CellType.Unknown) {
            numEmpty++;
            numUnknown++;
        }
    }

    return numEmpty === 0 ? 0 : numUnknown / numEmpty;
}

/**
 * Take away information from a solvable board, one piece at a time,
 * keeping each removal only if the board can still be solved within the given limits.
 * Removing information is what makes a puzzle harder: the player must work out what they'd otherwise have been told.
 */
export function reduceBoard(board: SolvableBoard, options: ReductionOptions): { board: SolvableBoard; result: SolveResult } {
    const removals: Removal[] = [];

    board.cells.forEach((cell, index) => {
        if (cell === null) {
            return;
        }

        if (cell.type !== CellType.Obscured) {
            removals.push(hideInitialClue(index));
        }

        removals.push(replaceWithUnknown(index));
        removals.push(removeCountType(index));
    });

    let result = solveBoard(board, { maxLevel: options.maxLevel });
    const lookahead = options.lookahead ?? 1;

    options.random.shuffle(removals);
    let pending = removals;

    // Removing information never makes a board easier to solve. So once a removal leaves the board unsolvable (or too hard),
    // it always will, and needn't be tried again. Removals that can't be applied yet (a cell can't show a ? until it's hidden) stay pending.
    while (true) { // eslint-disable-line no-constant-condition
        const stillPending: Removal[] = [];
        let best: { removal: Removal; board: SolvableBoard; result: SolveResult } | null = null;
        let numValid = 0;

        for (let i = 0; i < pending.length; i++) {
            const removal = pending[i];

            if (numValid >= lookahead) {
                stillPending.push(removal);
                continue;
            }

            const candidate = removal(board);

            if (candidate === null) {
                stillPending.push(removal);
                continue;
            }

            if (countUnknownFraction(candidate) > options.maxUnknownFraction) {
                stillPending.push(removal);
                continue;
            }

            const candidateResult = solveBoard(candidate, { maxLevel: options.maxLevel });

            if (!candidateResult.solved || (options.maxScore !== undefined && candidateResult.score > options.maxScore)) {
                continue;
            }

            numValid++;
            stillPending.push(removal);

            if (best === null || candidateResult.score > best.result.score) {
                best = { removal, board: candidate, result: candidateResult };
            }
        }

        if (best === null) {
            break;
        }

        board = best.board;
        result = best.result;
        const accepted = best.removal;
        pending = stillPending.filter(removal => removal !== accepted);
    }

    return { board, result };
}

export interface ImprovementOptions extends ReductionOptions {
    /** How many times to put some information back and take it away again. */
    iterations: number;

    /** Most cells to restore information to, each iteration. */
    maxRestored?: number;

    /** Time (as from Date.now) after which to stop, even if iterations remain. */
    deadline?: number;

    /** Stop once the board scores at least this much. */
    targetScore?: number;
}

/**
 * Greedy removal gets stuck: the hardest puzzle reachable from a board often needs a different piece of information kept.
 * So repeatedly put back some of what was removed, remove again, and keep the result whenever it's at least as hard.
 */
export function improveBoard(
    fullBoard: SolvableBoard,
    start: { board: SolvableBoard; result: SolveResult },
    options: ImprovementOptions,
) {
    let best = start;
    const maxRestored = options.maxRestored ?? 4;

    for (let iteration = 0; iteration < options.iterations; iteration++) {
        if (options.deadline !== undefined && Date.now() > options.deadline) {
            break;
        }

        if (options.targetScore !== undefined && best.result.score >= options.targetScore) {
            break;
        }

        const changedIndexes = fullBoard.cells
            .map((_, index) => index)
            .filter(index => fullBoard.cells[index] !== best.board.cells[index] || fullBoard.underlying[index] !== best.board.underlying[index]);

        if (changedIndexes.length === 0) {
            break;
        }

        options.random.shuffle(changedIndexes);
        const numToRestore = 1 + options.random.getInt(Math.min(maxRestored, changedIndexes.length));

        const perturbed = copyBoard(best.board);
        for (const index of changedIndexes.slice(0, numToRestore)) {
            perturbed.cells[index] = fullBoard.cells[index];
            perturbed.underlying[index] = fullBoard.underlying[index];
        }

        const candidate = reduceBoard(perturbed, options);

        if (candidate.result.solved && candidate.result.score >= best.result.score) {
            best = candidate;
        }
    }

    return best;
}
