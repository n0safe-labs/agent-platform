import { describe, expect, it } from 'vitest';
import { detectCostAnomalies } from './cost-anomaly';

describe('detectCostAnomalies', () => {
    it('flags a relative cost spike against a stable baseline', () => {
        const report = detectCostAnomalies(
            [10, 10, 10, 10],
            [
                { id: 'normal', cost: 10 },
                { id: 'close', cost: 14 },
                { id: 'spike', cost: 16 },
            ],
        );
        expect(report.baseline).toMatchObject({ count: 4, mean: 10, median: 10, stdDev: 0, min: 10, max: 10 });
        expect(report.anomalies.map((anomaly) => anomaly.observation.id)).toEqual(['spike']);
        expect(report.anomalies[0]).toMatchObject({
            cost: 16,
            delta: 6,
            ratio: 1.6,
            zScore: null,
            reasons: ['relative'],
            anomalous: true,
        });
        expect(report.results.filter((result) => !result.anomalous)).toHaveLength(2);
    });

    it('supports an absolute rise threshold independent of the relative threshold', () => {
        const report = detectCostAnomalies([100, 100], [{ cost: 103 }, { cost: 106 }], {
            relativeThreshold: 1,
            absoluteThreshold: 5,
        });
        expect(report.anomalies).toHaveLength(1);
        expect(report.anomalies[0].reasons).toEqual(['absolute']);
        expect(report.anomalies[0].cost).toBe(106);
    });

    it('flags statistical outliers with a z-score threshold', () => {
        const report = detectCostAnomalies([8, 12], [{ cost: 16 }, { cost: 17 }], {
            relativeThreshold: 10,
            zScoreThreshold: 3,
        });
        const [edge, outlier] = report.results;
        expect(edge.zScore).toBe(3);
        expect(edge.anomalous).toBe(false);
        expect(outlier.zScore).toBe(3.5);
        expect(outlier.reasons).toEqual(['zscore']);
    });

    it('reports every triggered reason in a stable order', () => {
        const report = detectCostAnomalies([100, 100, 100], [{ cost: 106 }], {
            relativeThreshold: 0.01,
            absoluteThreshold: 1,
        });
        expect(report.results[0].reasons).toEqual(['relative', 'absolute']);
    });

    it('computes mean, median and population standard deviation', () => {
        const report = detectCostAnomalies([10, 20, 30], []);
        expect(report.baseline.mean).toBe(20);
        expect(report.baseline.median).toBe(20);
        expect(report.baseline.stdDev).toBeCloseTo(Math.sqrt(200 / 3));
        expect(report.anomalies).toEqual([]);
    });

    it('uses a zero ratio and null z-score when the baseline has no spread', () => {
        const report = detectCostAnomalies([0, 0], [{ cost: 1 }]);
        expect(report.baseline.mean).toBe(0);
        expect(report.results[0]).toMatchObject({ ratio: null, zScore: null, reasons: ['relative'] });
    });

    it('validates baseline and observation inputs', () => {
        expect(() => detectCostAnomalies([], [{ cost: 1 }])).toThrow(RangeError);
        expect(() => detectCostAnomalies([1], [{ cost: 1 }], { minBaselineSamples: 2 })).toThrow(RangeError);
        expect(() => detectCostAnomalies([-1], [{ cost: 1 }])).toThrow(RangeError);
        expect(() => detectCostAnomalies([1], [{ cost: -1 }])).toThrow(RangeError);
        expect(() => detectCostAnomalies([1], [{ cost: 1 }], { zScoreThreshold: -1 })).toThrow(RangeError);
        expect(() => detectCostAnomalies([1], [{ cost: Number.NaN }])).toThrow(TypeError);
    });
});
