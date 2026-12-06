import { Random } from 'src/utils/random';
import { GeneratedBoard, GenerationConfig, generateBoard } from './generateBoard';
import { getConfiguration } from './getConfiguration';
import { DeductionLevel } from './solveBoard';

export interface DifficultyTarget {
    /** The hardest kind of deduction the puzzle may require. */
    maxDeductionLevel: DeductionLevel;

    /** Keep generating until a puzzle scores at least this much (or time runs out). */
    minScore: number;

    /** No puzzle may score more than this. */
    maxScore?: number;

    /** Settings for how hard each attempt tries to make its puzzle. */
    lookahead: number;
    iterations: number;

    /** Optionally narrow the range of gaps in the board. Fewer gaps make for harder puzzles, as cells have more neighbours. */
    gapFraction?: [number, number];

    /** How long to spend looking for a puzzle that meets the target. The best found so far is used once it runs out. */
    timeLimitMs: number;
}

/**
 * The first puzzle of the day: it never needs more than two clues at once (or one clue plus the bomb count),
 * but needs that a few times.
 */
export const easyTarget: DifficultyTarget = {
    maxDeductionLevel: DeductionLevel.Pair,
    minScore: 8,
    maxScore: 15,
    lookahead: 2,
    iterations: 20,
    timeLimitMs: 4000,
};

/** The second puzzle of the day: as hard as can be found in the time available. */
export const hardTarget: DifficultyTarget = {
    maxDeductionLevel: DeductionLevel.Global,
    minScore: 60,
    lookahead: 3,
    iterations: 100,
    gapFraction: [0.05, 0.25],
    timeLimitMs: 12000,
};

/** Generate puzzles until one meets the target, or time runs out. Returns the best one found. */
export function generatePuzzle(target: DifficultyTarget, random = new Random()): GeneratedBoard {
    const deadline = Date.now() + target.timeLimitMs;
    let best: GeneratedBoard | null = null;

    do {
        const config: GenerationConfig = {
            ...getConfiguration(random),
            seed: random.getFloat().toString(),
            maxDeductionLevel: target.maxDeductionLevel,
            maxScore: target.maxScore,
            lookahead: target.lookahead,
            iterations: target.iterations,
            deadline,
        };

        if (target.gapFraction) {
            config.gapFraction = random.getFloat(...target.gapFraction);
        }

        let board: GeneratedBoard;
        try {
            board = generateBoard(config);
        }
        catch (error) {
            console.log(`Failed to generate a board: ${error}`);
            continue;
        }

        console.log(`Generated a board with difficulty ${JSON.stringify(board.difficulty)}`);

        if (best === null || board.difficulty.score > best.difficulty.score) {
            best = board;
        }

        if (best.difficulty.score >= target.minScore) {
            break;
        }
    } while (Date.now() < deadline);

    if (best === null) {
        throw new Error('Failed to generate any board');
    }

    return best;
}
