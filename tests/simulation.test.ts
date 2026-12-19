import { describe, expect, it } from 'vitest';
import wordData from '../src/generated/word-data.json';
import { loadData, simulate } from '../scripts/benchmark.ts';

const data = loadData();
const curatedCount = wordData.curated.length;

describe('offline policy simulation', () => {
  it('solves every curated answer in at most six guesses in Normal mode', () => {
    const report = simulate(data, 'curated', 'normal');
    expect(report.failures).toBe(0);
    expect(report.worstCase).toBeLessThanOrEqual(6);
    expect(report.answers).toBe(curatedCount);
    expect(report.averageGuesses).toBeLessThan(4);
  }, 30000);

  it('solves every curated answer in at most six guesses in Hard mode', () => {
    const report = simulate(data, 'curated', 'hard');
    expect(report.failures).toBe(0);
    expect(report.worstCase).toBeLessThanOrEqual(6);
    expect(report.answers).toBe(curatedCount);
    expect(report.averageGuesses).toBeLessThan(4);
  }, 30000);

  it('solves every Olson answer in at most six guesses in both modes', () => {
    expect(simulate(data, 'olson', 'normal').failures).toBe(0);
    expect(simulate(data, 'olson', 'hard').failures).toBe(0);
  }, 30000);
});
