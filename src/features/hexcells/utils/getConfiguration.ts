import { Random } from 'src/utils/random';
import { GenerationConfig } from './generateBoard';

/**
 * Pick a random board style. Clue "chances" are how much of each kind of information is offered to the generator:
 * any the puzzle doesn't need gets taken away again, so these shape the look of a puzzle more than its difficulty.
 */
export function getConfiguration(random = new Random()): GenerationConfig {
    const config: Omit<Required<GenerationConfig>, 'seed' | 'maxDeductionLevel' | 'maxScore' | 'targetScore' | 'lookahead' | 'iterations' | 'deadline'> = {
        orientation: 'portrait',
        numCells: 50,
        gapFraction: random.getFloat(0.08, 0.4),
        bombFraction: random.getFloat(0.3, 0.5),

        contiguousClueChance: random.getFloat(0.2, 0.6),
        splitClueChance: random.getFloat(0.2, 0.6),
        rowClueChance: random.getFloat(0.05, 0.25),
        radiusClueChance: random.getFloat(0, 0.05),

        unknownFraction: random.getFloat(0.05, 0.2),
    };

    // Feature one clue type heavily. (Or don't, for a more evenly-spread board.)
    switch (random.getInt(6)) {
        case 0:
            config.contiguousClueChance = 1;
            break;
        case 1:
            config.splitClueChance = 1;
            break;
        case 2:
            config.rowClueChance *= 3;
            break;
        case 3:
            config.radiusClueChance = random.getFloat(0.15, 0.3);
            break;
        case 4:
            config.unknownFraction *= 2;
            break;
    }

    return config;
}
