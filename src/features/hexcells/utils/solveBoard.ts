import { CellState, CellType, CountType } from '../types/CellState';
import { areValuesContiguous } from './areValuesContiguous';
import { getAdjacentIndexes, getIndexesInRadius, getIndexesInRow } from './indexes';
import type { Random } from 'src/utils/random';

/**
 * The kinds of reasoning a player might need, from easiest to hardest.
 * The solver always uses the easiest kind available, the way a person would:
 * nobody reaches for a three-clue argument while a clue with all its bombs found is sitting there.
 */
export enum DeductionLevel {
    /** One clue on its own: all of its remaining cells must be bombs, or none of them can be. */
    Trivial = 1,

    /** One clue on its own, using its {contiguous} or -split- marking. Or "no bombs left" / "all remaining cells are bombs". */
    Pattern = 2,

    /** Two overlapping clues considered together, or one clue together with the number of bombs remaining. */
    Pair = 3,

    /** Three linked clues considered together, or two together with the number of bombs remaining. */
    Triple = 4,

    /** Four to six linked clues, considered together. */
    Chain = 5,

    /** Up to five clues anywhere on the board, plus the number of bombs remaining. */
    Global = 6,
}

export interface SolveStep {
    level: DeductionLevel;

    /** The cells that could be resolved at this level, at this point in the solve. */
    indexes: number[];
}

export interface DifficultyRating {
    /** Overall difficulty. Roughly, the amount of "real thinking" the puzzle demands. */
    score: number;

    /** The hardest deduction the puzzle ever forces on the player. */
    maxLevel: DeductionLevel;

    /** How many times the player is stuck with nothing easier than two clues at once. */
    hardSteps: number;

    /** Number of steps needing each level of deduction, indexed by DeductionLevel. */
    stepsByLevel: number[];
}

export interface SolveResult extends DifficultyRating {
    solved: boolean;
    steps: SolveStep[];

    /** Cell indexes in the order they were resolved, for use as hints. */
    hints: number[];
}

export interface HintExplanation {
    /** Board indexes of the clues that, considered together, resolve the cell. */
    clueIndexes: number[];

    /** Whether the number of bombs remaining is also needed. */
    usesBombCount: boolean;

    level: DeductionLevel;
}

export interface SolvableBoard {
    columns: number;

    /** What the player initially sees. Hidden cells are Obscured. */
    cells: Array<CellState | null>;

    /** What each cell really is. */
    underlying: Array<CellState | null>;
}

export interface SolveOptions {
    /** Don't use deductions harder than this. If the board can't be finished without them, it's reported as unsolved. */
    maxLevel?: DeductionLevel;

    /** Used to shuffle the hint order of cells resolved in the same step. */
    random?: Random;
}

/**
 * How much "thinking" each step is worth, by the level it needed.
 * Weights grow steeply, because a step that needs three clues at once is far more than three times harder to spot than one.
 */
const levelWeights: Record<DeductionLevel, number> = {
    [DeductionLevel.Trivial]: 0,
    [DeductionLevel.Pattern]: 1,
    [DeductionLevel.Pair]: 3,
    [DeductionLevel.Triple]: 7,
    [DeductionLevel.Chain]: 12,
    [DeductionLevel.Global]: 15,
};

/**
 * No single deduction may need more things than this, considered together: more is too much to hold in your head.
 * The number of bombs remaining counts as one of them, when it's needed.
 */
export const maxCluesPerDeduction = 6;

/** Maximum search nodes for any single enumeration. Beyond this, a deduction is treated as unavailable. */
const searchBudget = 200_000;

const enum State {
    None = 0,
    Obscured = 1,
    Empty = 2,
    Bomb = 3,
}

interface SolverClue {
    /** Board index of the clue cell itself. */
    index: number;

    /** Board index of every position this clue counts. null where there is no cell. */
    slots: Array<number | null>;
    loop: boolean;
    countType: CountType;
    number: number;

    /** Obscured cells this clue still counts. */
    obscured: number[];

    /** Bombs still to be found among the obscured cells. */
    remaining: number;
}

type Deductions = Map<number, boolean>;

class Solver {
    private readonly rows: number;
    private readonly state: State[];
    private readonly clues: SolverClue[] = [];
    private bombsRemaining = 0;
    private numObscured = 0;

    constructor(private readonly board: SolvableBoard) {
        this.rows = Math.ceil(board.cells.length / board.columns);

        this.state = board.cells.map(cell => {
            if (cell === null) {
                return State.None;
            }
            if (cell.type === CellType.Obscured || cell.type === CellType.Hint) {
                return State.Obscured;
            }
            return cell.type === CellType.Bomb ? State.Bomb : State.Empty;
        });

        board.underlying.forEach((cell, index) => {
            if (cell?.type === CellType.Bomb && this.state[index] === State.Obscured) {
                this.bombsRemaining++;
            }
        });

        board.cells.forEach((cell, index) => {
            if (this.state[index] === State.Obscured) {
                this.numObscured++;
            }
            else if (cell !== null && this.state[index] === State.Empty) {
                this.addClue(index, cell);
            }
        });
    }

    get isSolved() {
        return this.numObscured === 0;
    }

    private addClue(index: number, cell: CellState) {
        let slots: Array<number | null>;

        switch (cell.type) {
            case CellType.AdjacentClue:
                slots = getAdjacentIndexes(index, this.board.columns, this.rows);
                break;
            case CellType.RowClue:
                slots = getIndexesInRow(index, cell.direction, this.board.columns, this.rows);
                break;
            case CellType.RadiusClue:
                slots = getIndexesInRadius(index, this.board.columns, this.rows);
                break;
            default:
                return;
        }

        slots = slots.map(slot => slot === null || this.state[slot] === State.None ? null : slot);

        this.clues.push({
            index,
            slots,
            loop: cell.type === CellType.AdjacentClue,
            countType: cell.countType,
            number: cell.number,
            obscured: [],
            remaining: 0,
        });
    }

    private refreshClues() {
        for (const clue of this.clues) {
            clue.obscured = [];
            let bombs = 0;
            for (const slot of clue.slots) {
                if (slot === null) {
                    continue;
                }
                if (this.state[slot] === State.Obscured) {
                    clue.obscured.push(slot);
                }
                else if (this.state[slot] === State.Bomb) {
                    bombs++;
                }
            }
            clue.remaining = clue.number - bombs;

            if (clue.remaining < 0 || clue.remaining > clue.obscured.length) {
                throw new Error('Board is inconsistent: a clue cannot be satisfied');
            }
        }
    }

    private get activeClues() {
        return this.clues.filter(clue => clue.obscured.length > 0);
    }

    /** Resolve the given cells, revealing whatever is underneath the empty ones. */
    apply(deductions: Deductions) {
        for (const [index, isBomb] of deductions) {
            const underlying = this.board.underlying[index];
            const reallyBomb = underlying?.type === CellType.Bomb;

            if (isBomb !== reallyBomb) {
                throw new Error(`Solver deduced the wrong value for cell ${index}`);
            }

            this.numObscured--;

            if (isBomb) {
                this.state[index] = State.Bomb;
                this.bombsRemaining--;
            }
            else {
                this.state[index] = State.Empty;
                if (underlying) {
                    this.addClue(index, underlying);
                }
            }
        }
    }

    /** Find the easiest level at which any cell can be resolved, and every cell that can be resolved at that level. */
    findDeductions(maxLevel: DeductionLevel): { level: DeductionLevel; deductions: Deductions } | null {
        this.refreshClues();
        const active = this.activeClues;

        const finders: Array<[DeductionLevel, () => Deductions]> = [
            [DeductionLevel.Trivial, () => this.findTrivial(active)],
            [DeductionLevel.Pattern, () => this.findPattern(active)],
            [DeductionLevel.Pair, () => this.findPairs(active)],
            [DeductionLevel.Triple, () => this.findTriples(active)],
            [DeductionLevel.Chain, () => this.findChains(active)],
            [DeductionLevel.Global, () => this.findGlobal(active)],
        ];

        for (const [level, find] of finders) {
            if (level > maxLevel) {
                break;
            }

            const deductions = find();
            if (deductions.size > 0) {
                return { level, deductions };
            }
        }

        return null;
    }

    private findTrivial(active: SolverClue[]) {
        const results: Deductions = new Map();

        for (const clue of active) {
            if (clue.remaining === 0) {
                clue.obscured.forEach(index => results.set(index, false));
            }
            else if (clue.remaining === clue.obscured.length) {
                clue.obscured.forEach(index => results.set(index, true));
            }
        }

        return results;
    }

    private findPattern(active: SolverClue[]) {
        const results: Deductions = new Map();

        if (this.bombsRemaining === 0 || this.bombsRemaining === this.numObscured) {
            const allBombs = this.bombsRemaining > 0;
            this.state.forEach((state, index) => {
                if (state === State.Obscured) {
                    results.set(index, allBombs);
                }
            });
            return results;
        }

        for (const clue of active) {
            if (clue.countType !== CountType.Normal) {
                this.addForced(results, [clue]);
            }
        }

        return results;
    }

    /** Two linked clues together, or one clue together with the number of bombs remaining. */
    private findPairs(active: SolverClue[]) {
        const results: Deductions = new Map();
        const neighbours = this.getClueNeighbours(active);

        for (let a = 0; a < active.length; a++) {
            for (const b of neighbours[a]) {
                if (b > a) {
                    this.addForced(results, [active[a], active[b]]);
                }
            }
            this.addForced(results, [active[a]], true);
        }

        return results;
    }

    /** Three linked clues together, or two linked clues together with the number of bombs remaining. */
    private findTriples(active: SolverClue[]) {
        const results: Deductions = new Map();
        const neighbours = this.getClueNeighbours(active);
        const seen = new Set<string>();

        for (let a = 0; a < active.length; a++) {
            for (const b of neighbours[a]) {
                if (b > a) {
                    this.addForced(results, [active[a], active[b]], true);
                }

                for (const c of new Set([...neighbours[a], ...neighbours[b]])) {
                    if (c === a || c === b) {
                        continue;
                    }

                    const key = [a, b, c].sort((x, y) => x - y).join(',');
                    if (seen.has(key)) {
                        continue;
                    }
                    seen.add(key);

                    this.addForced(results, [active[a], active[b], active[c]]);
                }
            }
        }

        return results;
    }

    /** Four to six linked clues together. */
    private findChains(active: SolverClue[]) {
        const results: Deductions = new Map();

        for (const component of this.getComponents(active)) {
            // Components of three or fewer clues were fully covered by the pair and triple checks.
            if (component.length > 3) {
                this.addSmallDeductions(results, component, false);
            }
        }

        return results;
    }

    /** Up to five clues, together with the number of bombs remaining. */
    private findGlobal(active: SolverClue[]) {
        const results: Deductions = new Map();
        this.addSmallDeductions(results, active, true);
        return results;
    }

    /**
     * Add the cells that some small enough set of the given clues can resolve: within maxCluesPerDeduction, counting the bomb count if used.
     * Every cell the whole set resolves is checked, and whatever the small set that explains it also resolves is added too.
     */
    private addSmallDeductions(results: Deductions, pool: SolverClue[], useCount: boolean) {
        const forcedByAll = this.getForced(pool, useCount);
        if (!forcedByAll) {
            return;
        }

        for (const target of forcedByAll.keys()) {
            if (results.has(target)) {
                continue;
            }

            const clues = this.findSmallestClueSet(target, pool, useCount);
            if (clues && clues.length + (useCount ? 1 : 0) <= maxCluesPerDeduction) {
                this.addForced(results, clues, useCount);
            }
        }
    }

    /**
     * Find a minimal set of the given clues that resolves the target cell, preferring clues close to it,
     * so the reasoning stays local. Null if even the whole pool doesn't resolve it.
     */
    private findSmallestClueSet(target: number, pool: SolverClue[], useCount: boolean): SolverClue[] | null {
        const forces = (clues: SolverClue[]) => this.getForced(clues, useCount)?.has(target) ?? false;

        // How many steps (through shared cells) each clue is from the target.
        const neighbours = this.getClueNeighbours(pool);
        const distance = pool.map(clue => clue.obscured.includes(target) ? 0 : Infinity);
        const queue = distance.flatMap((d, i) => d === 0 ? [i] : []);
        while (queue.length > 0) {
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            const current = queue.shift()!;
            for (const next of neighbours[current]) {
                if (distance[next] === Infinity) {
                    distance[next] = distance[current] + 1;
                    queue.push(next);
                }
            }
        }

        // Start with the nearest clues, and widen the circle until they resolve the target.
        const byDistance = pool.map((clue, i) => ({ clue, distance: distance[i] }))
            .sort((x, y) => x.distance - y.distance);

        let candidate: SolverClue[] | null = null;
        for (const radius of new Set(byDistance.map(entry => entry.distance))) {
            const within = byDistance.filter(entry => entry.distance <= radius).map(entry => entry.clue);
            if (forces(within)) {
                candidate = within;
                break;
            }
        }

        if (!candidate) {
            return null;
        }

        // Then drop any clue that isn't needed, furthest first.
        const needed = [...candidate];
        for (const clue of [...candidate].reverse()) {
            const without = needed.filter(other => other !== clue);
            if (forces(without)) {
                needed.splice(needed.indexOf(clue), 1);
            }
        }

        return needed;
    }

    /**
     * Every cell forced by the given clues together with the number of bombs remaining, where the clues may be in separate groups.
     * Works out each group's possibilities separately, for each number of bombs it might hold, then combines them.
     */
    private getForcedWithCount(clues: SolverClue[]): Deductions | null {
        const results: Deductions = new Map();

        const components = this.getComponents(clues);
        const constrained = new Set(components.flatMap(component => component.flatMap(clue => clue.obscured)));
        const free: number[] = [];
        this.state.forEach((state, index) => {
            if (state === State.Obscured && !constrained.has(index)) {
                free.push(index);
            }
        });

        // For each component, work out which cells can be bombs or empty, for each number of bombs the component might contain.
        type PerCount = Map<number, { cells: number[]; canBomb: boolean[]; canEmpty: boolean[] }>;
        const perComponent: PerCount[] = [];

        for (const component of components) {
            const cells = [...new Set(component.flatMap(clue => clue.obscured))];
            const byCount: PerCount = new Map();

            const completed = enumerate(this.state, component, cells, (assignment, numBombs) => {
                let entry = byCount.get(numBombs);
                if (!entry) {
                    entry = { cells, canBomb: new Array(cells.length).fill(false), canEmpty: new Array(cells.length).fill(false) };
                    byCount.set(numBombs, entry);
                }
                for (let i = 0; i < cells.length; i++) {
                    if (assignment[i]) {
                        entry.canBomb[i] = true;
                    }
                    else {
                        entry.canEmpty[i] = true;
                    }
                }
                return true;
            });

            if (!completed) {
                return null;
            }

            perComponent.push(byCount);
        }

        // Which totals can every component but one contain, between them?
        const totalsExcluding = (skip: number) => {
            let totals = new Set([0]);
            perComponent.forEach((byCount, i) => {
                if (i === skip) {
                    return;
                }
                const next = new Set<number>();
                for (const total of totals) {
                    for (const count of byCount.keys()) {
                        next.add(total + count);
                    }
                }
                totals = next;
            });
            return totals;
        };

        const fits = (bombsUsed: number) => {
            const leftForFree = this.bombsRemaining - bombsUsed;
            return leftForFree >= 0 && leftForFree <= free.length;
        };

        perComponent.forEach((byCount, i) => {
            const others = [...totalsExcluding(i)];
            let canBomb: boolean[] | null = null;
            let canEmpty: boolean[] | null = null;
            let cells: number[] = [];

            for (const [count, entry] of byCount) {
                if (!others.some(other => fits(other + count))) {
                    continue;
                }
                cells = entry.cells;
                canBomb = canBomb ? canBomb.map((value, j) => value || entry.canBomb[j]) : [...entry.canBomb];
                canEmpty = canEmpty ? canEmpty.map((value, j) => value || entry.canEmpty[j]) : [...entry.canEmpty];
            }

            if (canBomb && canEmpty) {
                for (let j = 0; j < cells.length; j++) {
                    if (canBomb[j] !== canEmpty[j]) {
                        results.set(cells[j], canBomb[j]);
                    }
                }
            }
        });

        if (free.length > 0) {
            const allTotals = totalsExcluding(-1);
            let freeCanBomb = false;
            let freeCanEmpty = false;
            for (const total of allTotals) {
                if (fits(total)) {
                    const leftForFree = this.bombsRemaining - total;
                    freeCanBomb ||= leftForFree > 0;
                    freeCanEmpty ||= leftForFree < free.length;
                }
            }
            if (freeCanBomb !== freeCanEmpty) {
                free.forEach(index => results.set(index, freeCanBomb));
            }
        }

        return results;
    }

    /**
     * Add every cell whose value is the same in every arrangement that satisfies all of the given clues.
     * If useCount is set, arrangements must also leave a possible number of bombs for every other obscured cell on the board,
     * and those other cells are resolved too if that forces them.
     */
    private addForced(results: Deductions, clues: SolverClue[], useCount = false) {
        this.getForced(clues, useCount)?.forEach((isBomb, index) => results.set(index, isBomb));
    }

    /** Every cell forced by the given clues (and optionally the bomb count), as for addForced. Null if the search ran out of budget. */
    private getForced(clues: SolverClue[], useCount = false): Deductions | null {
        const groups = this.getComponents(clues);

        if (groups.length > 1) {
            if (useCount) {
                return this.getForcedWithCount(clues);
            }

            // Without the bomb count, separate groups of clues can't affect each other.
            const results: Deductions = new Map();
            for (const group of groups) {
                const forced = this.getForcedJointly(group, false);
                if (!forced) {
                    return null;
                }
                forced.forEach((isBomb, index) => results.set(index, isBomb));
            }
            return results;
        }

        return this.getForcedJointly(clues, useCount);
    }

    /** As getForced, considering every arrangement of all of the clues' cells at once. Best for a single linked group of clues. */
    private getForcedJointly(clues: SolverClue[], useCount: boolean): Deductions | null {
        const results: Deductions = new Map();
        const cells = [...new Set(clues.flatMap(clue => clue.obscured))];
        const canBomb = new Array<boolean>(cells.length).fill(false);
        const canEmpty = new Array<boolean>(cells.length).fill(false);
        let undetermined = cells.length;

        const numOthers = this.numObscured - cells.length;
        let othersCanBomb = !useCount;
        let othersCanEmpty = !useCount;

        const completed = enumerate(this.state, clues, cells, (assignment, numBombs) => {
            if (useCount) {
                const leftForOthers = this.bombsRemaining - numBombs;
                if (leftForOthers < 0 || leftForOthers > numOthers) {
                    return true;
                }
                othersCanBomb ||= leftForOthers > 0;
                othersCanEmpty ||= leftForOthers < numOthers;
            }

            for (let i = 0; i < cells.length; i++) {
                const seenBefore = canBomb[i] || canEmpty[i];
                const bothNow = assignment[i] ? canEmpty[i] && !canBomb[i] : canBomb[i] && !canEmpty[i];
                if (assignment[i]) {
                    canBomb[i] = true;
                }
                else {
                    canEmpty[i] = true;
                }
                if (seenBefore && bothNow) {
                    undetermined--;
                }
            }
            return undetermined > 0 || !(othersCanBomb && othersCanEmpty);
        });

        if (!completed) {
            return null;
        }

        for (let i = 0; i < cells.length; i++) {
            if (canBomb[i] !== canEmpty[i]) {
                results.set(cells[i], canBomb[i]);
            }
        }

        if (useCount && numOthers > 0 && othersCanBomb !== othersCanEmpty) {
            const inClues = new Set(cells);
            this.state.forEach((state, index) => {
                if (state === State.Obscured && !inClues.has(index)) {
                    results.set(index, othersCanBomb);
                }
            });
        }

        return results;
    }

    /**
     * Find the easiest reasoning that resolves the given cell: the fewest clues, and whether the bomb count is needed.
     * Tries each level of deduction in turn, as the solver would, but only looks for ways of resolving this one cell.
     */
    explain(target: number): HintExplanation | null {
        this.refreshClues();
        const active = this.activeClues;

        const forces = (clues: SolverClue[], useCount: boolean) => this.getForced(clues, useCount)?.has(target) ?? false;
        const explanation = (clues: SolverClue[], usesBombCount: boolean, level: DeductionLevel): HintExplanation => ({
            clueIndexes: clues.map(clue => clue.index),
            usesBombCount,
            level,
        });

        const touching = active.filter(clue => clue.obscured.includes(target));

        for (const clue of touching) {
            if (clue.remaining === 0 || clue.remaining === clue.obscured.length) {
                return explanation([clue], false, DeductionLevel.Trivial);
            }
        }

        if (this.bombsRemaining === 0 || this.bombsRemaining === this.numObscured) {
            return explanation([], true, DeductionLevel.Pattern);
        }

        for (const clue of touching) {
            if (clue.countType !== CountType.Normal && forces([clue], false)) {
                return explanation([clue], false, DeductionLevel.Pattern);
            }
        }

        const neighbours = this.getClueNeighbours(active);
        const pairs: SolverClue[][] = [];
        active.forEach((clue, a) => neighbours[a].forEach(b => {
            if (b > a) {
                pairs.push([clue, active[b]]);
            }
        }));
        const includesTarget = (clues: SolverClue[]) => clues.some(clue => clue.obscured.includes(target));

        for (const pair of pairs) {
            if (includesTarget(pair) && forces(pair, false)) {
                return explanation(pair, false, DeductionLevel.Pair);
            }
        }

        // With the bomb count, a clue can resolve cells it doesn't touch.
        for (const clue of active) {
            if (forces([clue], true)) {
                return explanation([clue], true, DeductionLevel.Pair);
            }
        }

        for (const pair of pairs) {
            if (forces(pair, true)) {
                return explanation(pair, true, DeductionLevel.Triple);
            }
        }

        const seen = new Set<string>();
        for (let a = 0; a < active.length; a++) {
            for (const b of neighbours[a]) {
                for (const c of new Set([...neighbours[a], ...neighbours[b]])) {
                    if (c === a || c === b) {
                        continue;
                    }
                    const key = [a, b, c].sort((x, y) => x - y).join(',');
                    if (seen.has(key)) {
                        continue;
                    }
                    seen.add(key);

                    const triple = [active[a], active[b], active[c]];
                    if (includesTarget(triple) && forces(triple, false)) {
                        return explanation(triple, false, DeductionLevel.Triple);
                    }
                }
            }
        }

        // Beyond three clues, use the same search as the solver, so a hint never highlights more clues than the puzzle was built to need.
        for (const component of this.getComponents(active)) {
            if (includesTarget(component)) {
                const clues = this.findSmallestClueSet(target, component, false);
                if (clues) {
                    return explanation(clues, false, DeductionLevel.Chain);
                }
            }
        }

        const clues = this.findSmallestClueSet(target, active, true);
        if (clues) {
            return explanation(clues, true, DeductionLevel.Global);
        }

        return null;
    }

    /** For each active clue, the (indexes of) other active clues that share an obscured cell with it. */
    private getClueNeighbours(active: SolverClue[]) {
        const cluesByCell = new Map<number, number[]>();
        active.forEach((clue, clueIndex) => {
            for (const cell of clue.obscured) {
                const list = cluesByCell.get(cell);
                if (list) {
                    list.push(clueIndex);
                }
                else {
                    cluesByCell.set(cell, [clueIndex]);
                }
            }
        });

        return active.map(clue => {
            const result = new Set<number>();
            for (const cell of clue.obscured) {
                // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                cluesByCell.get(cell)!.forEach(other => result.add(other));
            }
            result.delete(active.indexOf(clue));
            return [...result];
        });
    }

    /** Group active clues into sets that are linked by shared obscured cells. */
    private getComponents(active: SolverClue[]) {
        const neighbours = this.getClueNeighbours(active);
        const visited = new Array<boolean>(active.length).fill(false);
        const components: SolverClue[][] = [];

        for (let start = 0; start < active.length; start++) {
            if (visited[start]) {
                continue;
            }
            const component: SolverClue[] = [];
            const queue = [start];
            visited[start] = true;
            while (queue.length > 0) {
                // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                const current = queue.pop()!;
                component.push(active[current]);
                for (const next of neighbours[current]) {
                    if (!visited[next]) {
                        visited[next] = true;
                        queue.push(next);
                    }
                }
            }
            components.push(component);
        }

        return components;
    }
}

/**
 * Visit every bomb/empty assignment of the given cells that satisfies all of the given clues.
 * The callback returns false to stop early. Returns false if the search budget ran out, true otherwise.
 */
function enumerate(
    state: State[],
    clues: SolverClue[],
    cells: number[],
    onSolution: (assignment: boolean[], numBombs: number) => boolean,
): boolean {
    const position = new Map<number, number>();
    cells.forEach((cell, i) => position.set(cell, i));

    const cluesOfCell: number[][] = cells.map(() => []);
    clues.forEach((clue, clueIndex) => {
        for (const cell of clue.obscured) {
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            cluesOfCell[position.get(cell)!].push(clueIndex);
        }
    });

    const bombsAssigned = new Array<number>(clues.length).fill(0);
    const unassigned = clues.map(clue => clue.obscured.length);
    const assignment = new Array<boolean>(cells.length).fill(false);

    const patternHolds = (clue: SolverClue) => {
        if (clue.countType === CountType.Normal) {
            return true;
        }
        const values = clue.slots.map(slot => {
            if (slot === null) {
                return false;
            }
            if (state[slot] === State.Obscured) {
                // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                return assignment[position.get(slot)!];
            }
            return state[slot] === State.Bomb;
        });
        return areValuesContiguous(values, value => value, clue.loop) === (clue.countType === CountType.Contiguous);
    };

    let nodes = 0;
    let stopped = false;

    const visit = (i: number, numBombs: number): void => {
        if (stopped) {
            return;
        }
        if (++nodes > searchBudget) {
            stopped = true;
            return;
        }

        if (i === cells.length) {
            if (!onSolution(assignment, numBombs)) {
                stopped = true;
            }
            return;
        }

        for (const value of [false, true]) {
            assignment[i] = value;
            let ok = true;

            for (const clueIndex of cluesOfCell[i]) {
                unassigned[clueIndex]--;
                if (value) {
                    bombsAssigned[clueIndex]++;
                }
            }

            for (const clueIndex of cluesOfCell[i]) {
                const clue = clues[clueIndex];
                const assigned = bombsAssigned[clueIndex];
                if (assigned > clue.remaining || assigned + unassigned[clueIndex] < clue.remaining) {
                    ok = false;
                    break;
                }
                if (unassigned[clueIndex] === 0 && !patternHolds(clue)) {
                    ok = false;
                    break;
                }
            }

            if (ok) {
                visit(i + 1, numBombs + (value ? 1 : 0));
            }

            for (const clueIndex of cluesOfCell[i]) {
                unassigned[clueIndex]++;
                if (value) {
                    bombsAssigned[clueIndex]--;
                }
            }

            if (stopped) {
                return;
            }
        }
    };

    visit(0, 0);

    return nodes <= searchBudget;
}

export function rateSteps(steps: SolveStep[]): DifficultyRating {
    const stepsByLevel = new Array<number>(DeductionLevel.Global + 1).fill(0);
    let score = 0;
    let maxLevel = DeductionLevel.Trivial;

    for (const step of steps) {
        stepsByLevel[step.level]++;
        maxLevel = Math.max(maxLevel, step.level);

        // A hard step is harder still when there's only one place it can be made: there's nowhere else to look.
        const scarcity = step.indexes.length <= 2 ? 1.5 : step.indexes.length <= 4 ? 1 : 0.75;
        score += levelWeights[step.level] * scarcity;
    }

    return {
        score: Math.round(score),
        maxLevel,
        hardSteps: steps.filter(step => step.level >= DeductionLevel.Pair).length,
        stepsByLevel,
    };
}

/** Solve a board the way a person would: always making the easiest deductions available. */
export function solveBoard(board: SolvableBoard, options: SolveOptions = {}): SolveResult {
    const maxLevel = options.maxLevel ?? DeductionLevel.Global;
    const solver = new Solver(board);
    const steps: SolveStep[] = [];
    const hints: number[] = [];

    while (!solver.isSolved) {
        const found = solver.findDeductions(maxLevel);
        if (!found) {
            break;
        }

        const indexes = [...found.deductions.keys()];
        options.random?.shuffle(indexes);
        steps.push({ level: found.level, indexes });
        hints.push(...indexes);

        solver.apply(found.deductions);
    }

    return {
        solved: solver.isSolved,
        steps,
        hints,
        ...rateSteps(steps),
    };
}

/**
 * Explain how a cell can be resolved, from what the player can currently see:
 * which clues (and whether the bomb count) let them work it out. Null if it can't be resolved yet.
 * Hint cells are treated as obscured.
 */
export function explainCell(board: SolvableBoard, index: number): HintExplanation | null {
    return new Solver(board).explain(index);
}
