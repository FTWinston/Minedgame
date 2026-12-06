import type { CellBoardDefinition } from '../types/CellBoard';
import { CellState, CellType, CountType, RowDirection, UnderlyingCellState } from '../types/CellState';
import { areValuesContiguous } from './areValuesContiguous';
import { ShapeConfig, generateBoardShape } from './generateBoardShape';
import { coordinateFromIndex, getAdjacentIndexes, getIndexesInRadius, getIndexesInRow } from './indexes';
import { isClueCell } from './isClueCell';
import { improveBoard, reduceBoard } from './reduceBoard';
import { DeductionLevel, DifficultyRating, SolvableBoard, solveBoard } from './solveBoard';
import { Random, generateSeed } from 'src/utils/random';

export interface GenerationConfig extends ShapeConfig {
    /** Seed to use for all random generation. */
    seed?: string;

    /** Fraction of cells that are bombs. */
    bombFraction: number;

    /** Most of the empty cells that may show a ? instead of a number, as a fraction. Higher values allow harder puzzles. */
    unknownFraction?: number;

    /** Chance of a clue whose bombs are contiguous being offered a {contiguous} marking. Markings the puzzle doesn't need are removed. */
    contiguousClueChance?: number;

    /** Chance of a clue whose bombs are not contiguous being offered a -split- marking. Markings the puzzle doesn't need are removed. */
    splitClueChance?: number;

    /** Chance of each position at the edge of the board being offered a row clue. Row clues the puzzle doesn't need are removed. */
    rowClueChance?: number;

    /** Chance of each empty cell being offered as a radius clue. Radius clues the puzzle doesn't need are removed. */
    radiusClueChance?: number;

    /** The hardest kind of deduction the puzzle may require. */
    maxDeductionLevel?: DeductionLevel;

    /** The highest difficulty score the puzzle may have. */
    maxScore?: number;

    /** Stop looking for a harder puzzle once one scores at least this much. */
    targetScore?: number;

    /** How many ways of removing information to compare at each step. Higher values make harder puzzles, more slowly. */
    lookahead?: number;

    /** How many rounds of putting information back and removing it again, looking for a harder puzzle. */
    iterations?: number;

    /** Time (as from Date.now) after which to stop looking for a harder puzzle, even if iterations remain. */
    deadline?: number;
}

export type GeneratedBoard = CellBoardDefinition & { difficulty: DifficultyRating };

const allDirections = [
    RowDirection.TopToBottom,
    RowDirection.BottomToTop,
    RowDirection.TLBR,
    RowDirection.BLTR,
    RowDirection.BRTL,
    RowDirection.TRBL,
];

function countBombs(underlying: Array<CellState | null>, indexes: Array<number | null>) {
    return indexes.filter(index => index !== null && underlying[index]?.type === CellType.Bomb).length;
}

/** Decide whether a clue offers a {contiguous} or -split- marking. */
function pickCountType(
    random: Random,
    config: GenerationConfig,
    underlying: Array<CellState | null>,
    indexes: Array<number | null>,
    numBombs: number,
    loop: boolean,
): CountType {
    if (numBombs < 2) {
        return CountType.Normal;
    }

    const contiguous = areValuesContiguous(indexes, index => index !== null && underlying[index]?.type === CellType.Bomb, loop);

    if (contiguous) {
        return random.getBoolean(config.contiguousClueChance ?? 0) ? CountType.Contiguous : CountType.Normal;
    }

    return random.getBoolean(config.splitClueChance ?? 0) ? CountType.Split : CountType.Normal;
}

/** Positions outside the board (or in its gaps) that could hold a row clue, and the directions it could point. */
function getRowCluePositions(cells: Array<CellState | null>, columns: number, rows: number) {
    const results: Array<{ index: number; directions: RowDirection[] }> = [];

    cells.forEach((cell, index) => {
        if (cell !== null) {
            return;
        }

        const directions = allDirections.filter(direction => {
            const rowCells = getIndexesInRow(index, direction, columns, rows).map(rowIndex => cells[rowIndex]);
            return rowCells.length > 0 && rowCells[0] !== null && rowCells.filter(rowCell => rowCell !== null).length > 3;
        });

        if (directions.length > 0) {
            results.push({ index, directions });
        }
    });

    return results;
}

/**
 * Lay out a full solution: where every bomb is, and the number in every empty cell.
 * Also offer extra information (row and radius clues, contiguous and split markings) that the puzzle may or may not end up keeping.
 */
function createSolution(config: GenerationConfig, random: Random) {
    const { cells: shape, rows, columns } = generateBoardShape<CellState>(config, random, { type: CellType.Obscured });

    const underlying: Array<CellState | null> = shape.map(cell => {
        if (cell === null) {
            return null;
        }
        return random.getBoolean(config.bombFraction)
            ? { type: CellType.Bomb }
            : { type: CellType.Unknown };
    });

    // Row clues sit in empty positions, pointing into the board.
    for (const { index, directions } of getRowCluePositions(shape, columns, rows)) {
        if (!random.getBoolean(config.rowClueChance ?? 0)) {
            continue;
        }

        const direction = random.pick(directions);
        const rowIndexes = getIndexesInRow(index, direction, columns, rows);
        const number = countBombs(underlying, rowIndexes);
        if (number === 0) {
            continue;
        }

        underlying[index] = {
            type: CellType.RowClue,
            direction,
            number,
            countType: pickCountType(random, config, underlying, rowIndexes.map(rowIndex => shape[rowIndex] === null ? null : rowIndex), number, false),
        };
    }

    // Every other empty cell gets a number: either a radius clue or a normal one.
    shape.forEach((cell, index) => {
        if (cell === null || underlying[index]?.type !== CellType.Unknown) {
            return;
        }

        const { row, col } = coordinateFromIndex(index, columns);
        const canBeRadius = col > 1 && col < columns - 2 && row > 1 && row < rows - 2;

        if (canBeRadius && random.getBoolean(config.radiusClueChance ?? 0)) {
            const number = countBombs(underlying, getIndexesInRadius(index, columns, rows));
            if (number > 0) {
                underlying[index] = { type: CellType.RadiusClue, countType: CountType.Normal, number };
                return;
            }
        }

        const adjacent = getAdjacentIndexes(index, columns, rows).map(adjacentIndex => adjacentIndex === null || shape[adjacentIndex] === null ? null : adjacentIndex);
        const number = countBombs(underlying, adjacent);

        underlying[index] = {
            type: CellType.AdjacentClue,
            number,
            countType: pickCountType(random, config, underlying, adjacent, number, true),
        };
    });

    // Start with everything that isn't a bomb revealed. Information will then be taken away.
    const cells = underlying.map(cell => {
        if (cell === null) {
            return null;
        }
        return cell.type === CellType.Bomb ? { type: CellType.Obscured } : cell;
    }) as Array<CellState | null>;

    const board: SolvableBoard = { columns, cells, underlying };
    return { board, rows };
}

function getTargetIndexes(board: SolvableBoard, index: number, rows: number): number[] {
    const cell = board.underlying[index];
    let indexes: Array<number | null>;

    switch (cell?.type) {
        case CellType.AdjacentClue:
            indexes = getAdjacentIndexes(index, board.columns, rows);
            break;
        case CellType.RowClue:
            indexes = getIndexesInRow(index, cell.direction, board.columns, rows);
            break;
        case CellType.RadiusClue:
            indexes = getIndexesInRadius(index, board.columns, rows);
            break;
        default:
            return [];
    }

    return indexes.filter(target => target !== null && board.underlying[target] !== null) as number[];
}

/** Add the extra info that goes into "display" and "underlying" versions of the cells. */
function createBoardDefinition(board: SolvableBoard, rows: number, hints: number[]): CellBoardDefinition {
    const targetsByClue = new Map<number, number[]>();
    board.underlying.forEach((cell, index) => {
        if (isClueCell(cell)) {
            targetsByClue.set(index, getTargetIndexes(board, index, rows));
        }
    });

    const underlying = board.underlying.map((cell, index) => {
        if (cell === null) {
            return null;
        }

        const result = { ...cell } as UnderlyingCellState;

        if (isClueCell(result)) {
            result.targetIndexes = targetsByClue.get(index) ?? [];
        }

        if (result.type === CellType.AdjacentClue || result.type === CellType.Bomb || result.type === CellType.Unknown) {
            result.clueIndexes = [...targetsByClue.entries()]
                .filter(([, targets]) => targets.includes(index))
                .map(([clueIndex]) => clueIndex);
        }

        return result;
    });

    return {
        cells: board.cells,
        underlying,
        columns: board.columns,
        hints,
    };
}

export function generateBoard(config: GenerationConfig): GeneratedBoard {
    const random = new Random(config.seed ?? generateSeed());

    const { board: fullBoard, rows } = createSolution(config, random);

    const reductionOptions = {
        random,
        maxLevel: config.maxDeductionLevel ?? DeductionLevel.Global,
        maxScore: config.maxScore,
        maxUnknownFraction: config.unknownFraction ?? 0,
        lookahead: config.lookahead,
    };

    const reduced = reduceBoard(fullBoard, reductionOptions);

    const { board } = improveBoard(fullBoard, reduced, {
        ...reductionOptions,
        iterations: config.iterations ?? 0,
        deadline: config.deadline,
        targetScore: config.targetScore,
    });

    // Solve once more, for the hint order.
    const result = solveBoard(board, { random });

    if (!result.solved) {
        throw new Error('generated unsolvable board!');
    }

    const { score, maxLevel, hardSteps, stepsByLevel } = result;

    return {
        ...createBoardDefinition(board, rows, result.hints),
        difficulty: { score, maxLevel, hardSteps, stepsByLevel },
    };
}
