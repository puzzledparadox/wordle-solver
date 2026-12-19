import { describe, expect, it } from 'vitest';
import wordData from '../src/generated/word-data.json';
import {
  ALL_GREEN,
  ALL_GREY,
  PATTERN_COUNT,
  patternFromString,
  patternFromTiles,
  patternToString,
  scoreWord,
  tileAt,
  tilesFromPattern,
} from '../src/lib/feedback.ts';
import { createSolverData, scoreIndexed } from '../src/lib/solver.ts';

describe('feedback patterns', () => {
  it('round-trips every pattern through tiles and base-3 digits', () => {
    for (let pattern = 0; pattern < PATTERN_COUNT; pattern++) {
      expect(patternFromTiles(tilesFromPattern(pattern))).toBe(pattern);
      expect(patternFromString(patternToString(pattern))).toBe(pattern);
      const tiles = tilesFromPattern(pattern);
      for (let i = 0; i < 5; i++) expect(tileAt(pattern, i)).toBe(tiles[i]);
    }
  });

  it('encodes digits in board order with position 0 least significant', () => {
    expect(patternToString(patternFromString('01220'))).toBe('01220');
    expect(patternFromString('01220')).toBe(0 + 1 * 3 + 2 * 9 + 2 * 27 + 0 * 81);
    expect(patternFromString('00000')).toBe(ALL_GREY);
    expect(patternFromString('22222')).toBe(ALL_GREEN);
  });

  it('rejects malformed pattern strings and wrong-length words', () => {
    expect(() => patternFromString('0122')).toThrow();
    expect(() => patternFromString('0122x')).toThrow();
    expect(() => scoreWord('four', 'crane')).toThrow();
    expect(() => scoreWord('crane', 'sixsix')).toThrow();
  });

  it('handles duplicate letters: greens first, then yellows left to right', () => {
    // al lee vs apple: a green, first l yellow, second l grey, first e grey, last e green
    expect(patternToString(scoreWord('allee', 'apple'))).toBe('21002');
    // eerie vs serve: e? and second e green, r green, last e green
    expect(patternToString(scoreWord('eerie', 'serve'))).toBe('02202');
    expect(scoreWord('crane', 'crane')).toBe(ALL_GREEN);
    expect(scoreWord('crane', 'slate')).toBe(patternFromString('00202'));
    // Guess has more s's than the answer: the green s is consumed before the leftmost extra s.
    expect(patternToString(scoreWord('sassy', 'assay'))).toBe('11202');
  });
});

describe('indexed scoring', () => {
  const data = createSolverData({
    allowedGuesses: wordData.allowedGuesses,
    curated: wordData.curated,
    olson: wordData.olson,
    all: wordData.allowedGuesses,
  });

  it('matches the reference scorer on tricky words and random pairs', () => {
    const tricky = ['allee', 'eerie', 'sassy', 'fluff', 'mummy', 'daddy', 'added', 'crane', 'roate', 'aback'];
    for (const guess of tricky) {
      for (const answer of tricky) {
        if (!data.wordIndex.has(guess) || !data.wordIndex.has(answer)) continue;
        expect(scoreIndexed(data, data.wordIndex.get(guess)!, data.wordIndex.get(answer)!)).toBe(
          scoreWord(guess, answer),
        );
      }
    }

    let seed = 0x12345678;
    const random = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed;
    };
    const n = data.words.length;
    for (let i = 0; i < 5000; i++) {
      const guessIndex = random() % n;
      const answerIndex = random() % n;
      expect(scoreIndexed(data, guessIndex, answerIndex)).toBe(
        scoreWord(data.words[guessIndex], data.words[answerIndex]),
      );
    }
  });
});
