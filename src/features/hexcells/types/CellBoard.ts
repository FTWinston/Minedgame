import { CellState, DisplayCellState, UnderlyingCellState } from './CellState';
import type { HintExplanation } from '../utils/solveBoard';

export interface CellBoardDefinition {
    columns: number;
    cells: Array<CellState | null>;
    underlying: Array<UnderlyingCellState | null>;
    hints: number[];
}

interface InstanceInfo {
    cells: Array<DisplayCellState | null>;
    numBombs: number;
    numErrors: number;
    hintsUsed: number;
    result?: 'success' | 'failure';
    errorIndex?: number;

    /** When the hint button is pressed twice, how the hinted cell can be worked out. */
    explanation?: HintExplanation & { index: number };
}

export interface MinimumResolvableBoardInfo {
    columns: number;
    cells: Array<CellState | null>;
    numBombs?: number;
}

export type CellBoard = Omit<CellBoardDefinition, 'cells'> & InstanceInfo;

export type CellBoardInfo = Omit<CellBoardDefinition, 'cells' | 'underlying' | 'hints'> & InstanceInfo;

export type CellBoardAction = {
    type: 'reveal';
    index: number;
} | {
    type: 'flag';
    index: number;
} | {
    type: 'hint';
} | {
    type: 'next';
    board: CellBoard;
} | {
    type: 'reset';
    board: CellBoard;
}