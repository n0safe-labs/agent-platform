import { describe, expect, it } from 'vitest';
import { resolve } from 'path';
import { checkDiGraph } from './di-graph';

describe('dependency injection graph', () => {
    it('every constructor argument of every provider and controller is injectable and provided', () => {
        const problems = checkDiGraph(resolve(__dirname, '../../../tsconfig.json'));
        expect(problems, problems.map((p) => `${p.module}: ${p.provider}(${p.parameter}) ${p.reason}`).join('\n')).toEqual([]);
    }, 180_000);
});
