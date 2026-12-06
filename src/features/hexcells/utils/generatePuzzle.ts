import { Random } from 'src/utils/random';
import { GeneratedBoard, GenerationConfig, generateBoard } from './generateBoard';
import { getConfiguration } from './getConfiguration';
import { DeductionLevel } from './solveBoard';

export interface DifficultyTarget {
    /** The hardest kind of deduction the puzzle may require. */
    maxDeductionLevel: DeductionLevel;

    /**
     * The range of difficulty scores to aim for. Each puzzle aims for a random score in this range.
     * Puzzles are generated until one scores at least minScore (or time runs out), and none may score more than maxScore.
     */
    minScore: number;
    maxScore: number;

    /** Settings for how hard each attempt tries to make its puzzle. */
    lookahead: number;
    iterations: number;

    /** Optionally narrow the range of gaps in the board. Fewer gaps make for harder puzzles, as cells have more neighbours. */
    gapFraction?: [number, number];

    /** How long to spend looking for a puzzle that meets the target. The best found so far is used once it runs out. */
    timeLimitMs: number;
}

/**
 * The first puzzle of the day, a warm-up: it never needs more than two clues at once (or one clue plus the bomb count),
 * and only needs that once or twice.
 */
export const easyTarget: DifficultyTarget = {
    maxDeductionLevel: DeductionLevel.Pair,
    minScore: 4,
    maxScore: 7,
    lookahead: 2,
    iterations: 20,
    timeLimitMs: 4000,
};

/** The second puzzle of the day: properly challenging, needing several hard deductions. (Play-testing found 67 about the limit.) */
export const hardTarget: DifficultyTarget = {
    maxDeductionLevel: DeductionLevel.Global,
    minScore: 45,
    maxScore: 70,
    lookahead: 3,
    iterations: 100,
    gapFraction: [0.05, 0.25],
    timeLimitMs: 12000,
};

/** Generate puzzles until one meets the target, or time runs out. Returns the best one found. */
export function generatePuzzle(target: DifficultyTarget, random = new Random()): GeneratedBoard {
    const deadline = Date.now() + target.timeLimitMs;
    let best: GeneratedBoard | null = null;

    // Without a goal, every puzzle would be pushed as close to maxScore as possible.
    const targetScore = target.minScore + random.getInt(target.maxScore - target.minScore + 1);

    do {
        const config: GenerationConfig = {
            ...getConfiguration(random),
            seed: random.getFloat().toString(),
            maxDeductionLevel: target.maxDeductionLevel,
            maxScore: target.maxScore,
            targetScore,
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
