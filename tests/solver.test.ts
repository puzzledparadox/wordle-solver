import { describe, expect, it } from 'vitest';
import openers from '../src/generated/openers.json';
import wordData from '../src/generated/word-data.json';
import { ALL_GREEN, patternFromString, scoreWord } from '../src/lib/feedback.ts';
import {
  consistentAllowed,
  createSolverData,
  filterTier,
  getAdvice,
  isOfficialHardLegal,
  isStrictlyConsistent,
  matchesRows,
  parseRows,
  rankGuesses,
} from '../src/lib/solver.ts';
import type { Row, SolverData } from '../src/lib/solver.ts';

const data = createSolverData({
  allowedGuesses: wordData.allowedGuesses,
  curated: wordData.curated,
  olson: wordData.olson,
  all: wordData.allowedGuesses,
});

function rowsFrom(...items: [string, string][]): Row[] {
  return items.map(([guess, pattern]) => ({ guess, pattern: patternFromString(pattern) }));
}

describe('solver data and input validation', () => {
  it('rejects unsorted, duplicate, invalid, or unknown words', () => {
    expect(() =>
      createSolverData({
        allowedGuesses: ['crane', 'crane'],
        curated: ['crane'],
        olson: ['crane'],
        all: ['crane'],
      }),
    ).toThrow();
    expect(() =>
      createSolverData({
        allowedGuesses: ['crane', 'slate'],
        curated: ['slate', 'crane'],
        olson: ['crane'],
        all: ['crane', 'slate'],
      }),
    ).toThrow();
    expect(() =>
      createSolverData({
        allowedGuesses: ['crane'],
        curated: ['cran3'],
        olson: ['crane'],
        all: ['crane'],
      }),
    ).toThrow();
    expect(() =>
      createSolverData({
        allowedGuesses: ['crane'],
        curated: ['slate'],
        olson: ['crane'],
        all: ['crane'],
      }),
    ).toThrow();
  });

  it('parses rows and rejects unknown guesses or bad patterns', () => {
    const parsed = parseRows(data, [{ guess: ' CRANE ', pattern: 0 }]);
    expect(parsed[0].guess).toBe('crane');
    expect(parsed[0].guessIndex).toBe(data.wordIndex.get('crane'));
    expect(() => parseRows(data, [{ guess: 'zzzzz', pattern: 0 }])).toThrow();
    expect(() => parseRows(data, [{ guess: 'crane', pattern: -1 }])).toThrow();
    expect(() => parseRows(data, [{ guess: 'crane', pattern: 243 }])).toThrow();
    expect(() => parseRows(data, [{ guess: 'crane', pattern: 1.5 }])).toThrow();
  });

  it('has sorted generated tiers with plausible sizes', () => {
    expect(data.words.length).toBe(wordData.allowedGuesses.length);
    expect(data.words.length).toBeGreaterThanOrEqual(14855);
    expect(data.tiers.curated.length).toBeGreaterThanOrEqual(3209);
    expect(data.tiers.olson.length).toBeGreaterThanOrEqual(2315);
    expect(data.tiers.all.length).toBe(data.words.length);
    expect(data.tiers.curated.length).toBeLessThanOrEqual(data.tiers.all.length);
    for (const tier of ['curated', 'olson', 'all'] as const) {
      const list = data.tiers[tier];
      for (let i = 1; i < list.length; i++) expect(list[i]).toBeGreaterThan(list[i - 1]);
    }
  });
});

describe('candidate filtering', () => {
  it('keeps exactly the tier words matching every coloured row', () => {
    const rows = rowsFrom(['crane', '00000'], ['roate', '01000']);
    const parsed = parseRows(data, rows);
    for (const tier of ['curated', 'olson', 'all'] as const) {
      const expected = data.tiers[tier].filter((idx) =>
        rows.every((row) => scoreWord(row.guess, data.words[idx]) === row.pattern),
      );
      expect(filterTier(data, tier, parsed)).toEqual(expected);
      expect(filterTier(data, tier, parsed).length).toBeGreaterThan(0);
    }
    const parsedOne = parseRows(data, rowsFrom(['allee', '21002']));
    expect(filterTier(data, 'all', parsedOne).map((idx) => data.words[idx])).toContain('apple');
    const allowed = consistentAllowed(data, parsed);
    expect(allowed.length).toBeGreaterThan(0);
    for (const idx of allowed) expect(matchesRows(data, idx, parsed)).toBe(true);
  });

  it('treats all-grey and duplicate-letter feedback strictly', () => {
    const rows = rowsFrom(['crane', '00000']);
    const parsed = parseRows(data, rows);
    const candidates = filterTier(data, 'curated', parsed).map((idx) => data.words[idx]);
    expect(candidates.length).toBeGreaterThan(0);
    for (const word of candidates) {
      for (const letter of 'crane') expect(word.includes(letter)).toBe(false);
    }
  });
});

describe('ranking', () => {
  it('ranks by expected remaining, then worst non-green bucket, then alphabetically', () => {
    const allowed = ['aaaaa', 'aaaab', 'aabaa', 'abaab', 'ababa', 'baaaa', 'babab', 'bbbbb'];
    const tiny = createSolverData({
      allowedGuesses: allowed,
      curated: allowed,
      olson: allowed,
      all: allowed,
    });
    const candidates = tiny.tiers.curated;
    const ranked = rankGuesses(tiny, candidates, tiny.tiers.all, allowed.length);

    const reference = allowed
      .map((word) => {
        const buckets = new Map<number, number>();
        for (const answer of allowed) {
          const pattern = scoreWord(word, answer);
          if (pattern === ALL_GREEN) continue;
          buckets.set(pattern, (buckets.get(pattern) ?? 0) + 1);
        }
        let sumSquares = 0;
        let worst = 0;
        for (const size of buckets.values()) {
          sumSquares += size * size;
          worst = Math.max(worst, size);
        }
        return { word, sumSquares, worst };
      })
      .sort((a, b) =>
        a.sumSquares !== b.sumSquares
          ? a.sumSquares - b.sumSquares
          : a.worst !== b.worst
            ? a.worst - b.worst
            : a.word.localeCompare(b.word),
      );

    expect(ranked.map((entry) => entry.word)).toEqual(reference.map((entry) => entry.word));
    for (let i = 0; i < ranked.length; i++) {
      expect(ranked[i].expectedRemaining).toBeCloseTo(reference[i].sumSquares / allowed.length);
      expect(ranked[i].worstBucket).toBe(reference[i].worst);
      if (i > 0) {
        const previous = ranked[i - 1];
        const tiedExpected = Math.abs(previous.expectedRemaining - ranked[i].expectedRemaining) < 1e-12;
        if (tiedExpected) {
          expect(previous.worstBucket <= ranked[i].worstBucket || previous.word < ranked[i].word).toBe(true);
        }
      }
    }

    // Every guess splits these three candidates into two singleton buckets, so alphabetical order breaks the tie.
    const tiedWords = ['aaaaa', 'aaaab', 'aabaa'];
    const tied = createSolverData({
      allowedGuesses: tiedWords,
      curated: tiedWords,
      olson: tiedWords,
      all: tiedWords,
    });
    const tiedRanked = rankGuesses(tied, tied.tiers.all, tied.tiers.all, 3);
    expect(tiedRanked.map((entry) => entry.word)).toEqual(tiedWords);
    expect(tiedRanked.every((entry) => entry.expectedRemaining === 2 / 3 && entry.worstBucket === 1)).toBe(true);
  });

  it('puts the all-green bucket at zero remaining candidates', () => {
    const tiny = createSolverData({
      allowedGuesses: ['aaaaa', 'aaaab'],
      curated: ['aaaaa', 'aaaab'],
      olson: ['aaaaa'],
      all: ['aaaaa', 'aaaab'],
    });
    const ranked = rankGuesses(tiny, tiny.tiers.all, tiny.tiers.all, 2);
    expect(ranked[0].word).toBe('aaaaa');
    expect(ranked[0].expectedRemaining).toBe(0.5);
    expect(ranked[0].worstBucket).toBe(1);
  });
});

describe('hard-mode validators', () => {
  it('implements the official Hard Mode rule (greens fixed, revealed letter counts kept, greys ignored)', () => {
    const rows = rowsFrom(['crane', '20110']);
    expect(isOfficialHardLegal(rows, 'cairn')).toBe(true);
    expect(isOfficialHardLegal(rows, 'canna')).toBe(true);
    expect(isOfficialHardLegal(rows, 'acorn')).toBe(false);
    expect(isOfficialHardLegal(rows, 'civic')).toBe(false);
    expect(isOfficialHardLegal(rows, 'cynic')).toBe(false);
    expect(isOfficialHardLegal([], 'crane')).toBe(true);
    expect(isOfficialHardLegal(rows, 'CRANE')).toBe(true);
    expect(isOfficialHardLegal(rows, 'toolong')).toBe(false);

    // A yellow at position 1 may still be played at position 1 under official rules.
    const yellow = rowsFrom(['crane', '01000']);
    expect(isOfficialHardLegal(yellow, 'brine')).toBe(true);
    expect(isStrictlyConsistent('brine', yellow)).toBe(false);
  });

  it('strict consistency requires the exact same feedback for every previous row', () => {
    const rows = rowsFrom(['allee', '21002']);
    expect(isStrictlyConsistent('apple', rows)).toBe(true);
    expect(isStrictlyConsistent('apply', rows)).toBe(false);
    expect(isStrictlyConsistent('allee', [])).toBe(true);
    expect(isStrictlyConsistent('zzzz', [])).toBe(false);
  });
});

describe('getAdvice', () => {
  it('uses the expected ranking on an empty board and agrees with the precomputed openers', () => {
    expect(openers.tiers.curated.normal.length).toBeGreaterThanOrEqual(4);
    expect(openers.tiers.all.normal.length).toBeGreaterThanOrEqual(4);
    expect(openers.tiers.olson.normal.length).toBeGreaterThanOrEqual(4);
    expect(openers.tiers.curated.hard.map((entry) => entry.word)).toEqual(['clamp', 'cramp', 'clasp', 'scalp']);
    for (const tier of ['curated', 'all', 'olson'] as const) {
      for (const mode of ['normal', 'hard'] as const) {
        for (const entry of openers.tiers[tier][mode]) expect(data.wordIndex.has(entry.word)).toBe(true);
      }
    }
    const advice = getAdvice(data, [], 'curated', 'normal');
    expect(advice.recommendation?.word).toBe(openers.tiers.curated.normal[0].word);
    expect(advice.recommendation?.expectedRemaining).toBeCloseTo(openers.tiers.curated.normal[0].expectedRemaining);
    expect(advice.candidatesByTier).toEqual({
      curated: data.tiers.curated.length,
      all: data.tiers.all.length,
      olson: data.tiers.olson.length,
    });
    expect(advice.remainingGuesses).toBe(6);
    expect(advice.alternates).toHaveLength(3);
  }, 15000);

  it('restricts Hard mode recommendations to strictly clue-respecting accepted words', () => {
    const rows = rowsFrom(['crane', '00000']);
    const parsed = parseRows(data, rows);
    const eligible = consistentAllowed(data, parsed);
    const advice = getAdvice(data, rows, 'curated', 'hard');
    expect(advice.recommendation).not.toBeNull();
    expect(eligible).toContain(advice.recommendation!.guessIndex);
    expect(isStrictlyConsistent(advice.recommendation!.word, rows)).toBe(true);
    for (const alternate of advice.alternates) {
      expect(eligible).toContain(alternate.guessIndex);
    }
    const normal = getAdvice(data, rows, 'curated', 'normal');
    expect(data.tiers.all).toContain(normal.recommendation!.guessIndex);
  });

  it('handles a five-guess Hard-mode endgame with a strictly consistent recommendation', () => {
    const rows = rowsFrom(['clamp', '00100']);
    const parsed = parseRows(data, rows);
    const eligible = consistentAllowed(data, parsed);
    const candidates = filterTier(data, 'curated', parsed);
    expect(candidates.length).toBeGreaterThan(5);
    for (const mode of ['normal', 'hard'] as const) {
      const advice = getAdvice(data, rows, 'curated', mode);
      expect(advice.remainingGuesses).toBe(5);
      expect(advice.recommendation).not.toBeNull();
      expect(advice.recommendation && isStrictlyConsistent(advice.recommendation.word, rows)).toBe(true);
      if (mode === 'hard') expect(eligible).toContain(advice.recommendation!.guessIndex);
    }
  });

  it('recommends only candidates when the candidate count fits in the remaining guesses', () => {
    const words = ['apple', 'apply', 'aptly', 'maple', 'zzzzz'];
    const tiny = createSolverData({
      allowedGuesses: words,
      curated: ['apple', 'apply', 'aptly'],
      olson: ['apple', 'apply', 'aptly'],
      all: words,
    });
    const rows = rowsFrom(['zzzzz', '00000']);
    const candidates = filterTier(tiny, 'curated', parseRows(tiny, rows));
    expect(candidates.map((idx) => tiny.words[idx])).toEqual(['apple', 'apply', 'aptly']);
    for (const mode of ['normal', 'hard'] as const) {
      const advice = getAdvice(tiny, rows, 'curated', mode);
      expect(advice.remainingGuesses).toBe(5);
      expect(candidates).toContain(advice.recommendation!.guessIndex);
    }
  });

  it('recommends the single remaining candidate directly', () => {
    const rows = rowsFrom(['aahed', '22222']);
    const curated = getAdvice(data, rows, 'curated', 'normal');
    expect(curated.noCandidates).toBe(true);
    expect(curated.feedbackImpossible).toBe(false);
    expect(curated.recommendation).toBeNull();
    expect(curated.candidatesByTier.curated).toBe(0);
    expect(curated.candidatesByTier.all).toBe(1);

    const all = getAdvice(data, rows, 'all', 'normal');
    expect(all.recommendation?.word).toBe('aahed');
    expect(all.recommendation?.expectedRemaining).toBe(0);
    expect(all.alternates).toEqual([]);
    expect(all.noCandidates).toBe(false);
  });

  it('flags contradictory feedback and out-of-guesses states', () => {
    const impossible = getAdvice(data, rowsFrom(['roate', '22222'], ['clamp', '22222']), 'curated', 'normal');
    expect(impossible.feedbackImpossible).toBe(true);
    expect(impossible.noCandidates).toBe(false);
    expect(impossible.recommendation).toBeNull();

    const fullRows = data.words.slice(0, 6).map((guess) => ({ guess, pattern: 0 }));
    const full = getAdvice(data, fullRows, 'all', 'normal');
    expect(full.remainingGuesses).toBe(0);
    expect(full.recommendation).toBeNull();
  });

  it('tier switching keeps clues and reports candidate counts for every tier', () => {
    const rows = rowsFrom(['clamp', '00100']);
    const curated = getAdvice(data, rows, 'curated', 'normal');
    const olson = getAdvice(data, rows, 'olson', 'normal');
    const all = getAdvice(data, rows, 'all', 'normal');
    expect(curated.candidatesByTier).toEqual(olson.candidatesByTier);
    expect(curated.candidatesByTier).toEqual(all.candidatesByTier);
    expect(all.candidatesByTier.all).toBeGreaterThanOrEqual(curated.candidatesByTier.curated);
    for (const advice of [curated, olson, all]) {
      expect(advice.recommendation).not.toBeNull();
      expect(advice.rowsUsed).toBe(1);
      expect(advice.remainingGuesses).toBe(5);
    }
  });

});

describe('tier data hygiene', () => {
  it('keeps every tier answer inside the accepted guess list', () => {
    expect(data.tiers.curated.length).toBeLessThanOrEqual(data.tiers.all.length);
    expect(data.tiers.olson.length).toBeLessThanOrEqual(data.tiers.curated.length);
    for (const tier of ['curated', 'olson'] as const) {
      const allowed = new Set(data.tiers.all);
      for (const index of data.tiers[tier]) expect(allowed.has(index)).toBe(true);
    }
  });
});
