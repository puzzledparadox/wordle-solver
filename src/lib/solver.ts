import { ALL_GREEN, PATTERN_COUNT, scoreWord, tileAt } from './feedback.ts';
import type { Pattern } from './feedback.ts';

export const MAX_GUESSES = 6;
export const TIER_IDS = ['curated', 'all', 'olson'] as const;
export type TierId = (typeof TIER_IDS)[number];
export type Mode = 'normal' | 'hard';

export interface Row {
  guess: string;
  pattern: Pattern;
}

export interface RankedGuess {
  word: string;
  guessIndex: number;
  expectedRemaining: number;
  worstBucket: number;
}

export interface SolverData {
  /** All accepted guesses, lowercase and sorted (index order is alphabetical). */
  words: string[];
  wordIndex: Map<string, number>;
  /** Indices into words for each answer tier. Every tier is sorted ascending. */
  tiers: Record<TierId, number[]>;
  /** n * 5 letter codes (0-25). */
  letters: Uint8Array;
  /** n * 26 letter counts. Mutated (decremented then restored) by scoreIndexed. */
  counts: Uint8Array;
}

export interface SolverInput {
  allowedGuesses: readonly string[];
  curated: readonly string[];
  olson: readonly string[];
  all: readonly string[];
}

export interface Advice {
  tier: TierId;
  mode: Mode;
  rowsUsed: number;
  remainingGuesses: number;
  candidatesByTier: Record<TierId, number>;
  recommendation: RankedGuess | null;
  alternates: RankedGuess[];
  /** No candidates in the active tier: offer widening to "all". */
  noCandidates: boolean;
  /** No consistent answer among all legal words: the entered clues are contradictory. */
  feedbackImpossible: boolean;
}

export function normalizeWord(word: string): string {
  return word.trim().toLowerCase();
}

function assertWordList(name: string, list: readonly string[]): string[] {
  const out: string[] = [];
  let previous = '';
  for (const raw of list) {
    const word = normalizeWord(raw);
    if (!/^[a-z]{5}$/.test(word)) throw new Error(`${name}: invalid word "${raw}"`);
    if (out.length > 0 && word <= previous) {
      throw new Error(`${name}: words must be unique and sorted ("${previous}" then "${word}")`);
    }
    out.push(word);
    previous = word;
  }
  return out;
}

export function createSolverData(input: SolverInput): SolverData {
  const words = assertWordList('allowedGuesses', input.allowedGuesses);
  const wordIndex = new Map<string, number>();
  for (let i = 0; i < words.length; i++) wordIndex.set(words[i], i);

  const letters = new Uint8Array(words.length * 5);
  const counts = new Uint8Array(words.length * 26);
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const lo = i * 5;
    const co = i * 26;
    for (let j = 0; j < 5; j++) {
      const code = word.charCodeAt(j) - 97;
      letters[lo + j] = code;
      counts[co + code]++;
    }
  }

  const toIndices = (name: string, list: readonly string[]): number[] => {
    const indices: number[] = [];
    let previous = -1;
    for (const raw of list) {
      const word = normalizeWord(raw);
      const idx = wordIndex.get(word);
      if (idx === undefined) throw new Error(`${name}: word "${word}" is not an accepted guess`);
      if (idx <= previous) throw new Error(`${name}: words must be unique and sorted`);
      indices.push(idx);
      previous = idx;
    }
    return indices;
  };

  const tiers: Record<TierId, number[]> = {
    curated: toIndices('curated', input.curated),
    all: toIndices('all', input.all),
    olson: toIndices('olson', input.olson),
  };

  return { words, wordIndex, tiers, letters, counts };
}

/** Optimized feedback: same result as scoreWord(words[guessIndex], words[answerIndex]). */
export function scoreIndexed(data: SolverData, guessIndex: number, answerIndex: number): Pattern {
  const L = data.letters;
  const C = data.counts;
  const go = guessIndex * 5;
  const ao = answerIndex * 5;
  const co = answerIndex * 26;

  const g0 = L[go];
  const g1 = L[go + 1];
  const g2 = L[go + 2];
  const g3 = L[go + 3];
  const g4 = L[go + 4];
  const a0 = L[ao];
  const a1 = L[ao + 1];
  const a2 = L[ao + 2];
  const a3 = L[ao + 3];
  const a4 = L[ao + 4];

  let pattern = 0;
  let green = 0;
  let matched = 0;

  if (g0 === a0) {
    green |= 1;
    matched |= 1;
    pattern += 2;
    C[co + g0]--;
  }
  if (g1 === a1) {
    green |= 2;
    matched |= 2;
    pattern += 6;
    C[co + g1]--;
  }
  if (g2 === a2) {
    green |= 4;
    matched |= 4;
    pattern += 18;
    C[co + g2]--;
  }
  if (g3 === a3) {
    green |= 8;
    matched |= 8;
    pattern += 54;
    C[co + g3]--;
  }
  if (g4 === a4) {
    green |= 16;
    matched |= 16;
    pattern += 162;
    C[co + g4]--;
  }

  if (!(green & 1)) {
    const k = co + g0;
    if (C[k] > 0) {
      C[k]--;
      matched |= 1;
      pattern += 1;
    }
  }
  if (!(green & 2)) {
    const k = co + g1;
    if (C[k] > 0) {
      C[k]--;
      matched |= 2;
      pattern += 3;
    }
  }
  if (!(green & 4)) {
    const k = co + g2;
    if (C[k] > 0) {
      C[k]--;
      matched |= 4;
      pattern += 9;
    }
  }
  if (!(green & 8)) {
    const k = co + g3;
    if (C[k] > 0) {
      C[k]--;
      matched |= 8;
      pattern += 27;
    }
  }
  if (!(green & 16)) {
    const k = co + g4;
    if (C[k] > 0) {
      C[k]--;
      matched |= 16;
      pattern += 81;
    }
  }

  if (matched & 1) C[co + g0]++;
  if (matched & 2) C[co + g1]++;
  if (matched & 4) C[co + g2]++;
  if (matched & 8) C[co + g3]++;
  if (matched & 16) C[co + g4]++;

  return pattern;
}

export interface ParsedRow {
  guess: string;
  guessIndex: number;
  pattern: Pattern;
}

export function parseRows(data: SolverData, rows: readonly Row[]): ParsedRow[] {
  if (rows.length > MAX_GUESSES) throw new Error('Too many rows');
  return rows.map((row) => {
    const guess = normalizeWord(row.guess);
    const guessIndex = data.wordIndex.get(guess);
    if (guessIndex === undefined) throw new Error(`Guess "${row.guess}" is not an accepted Wordle guess`);
    if (!Number.isInteger(row.pattern) || row.pattern < 0 || row.pattern >= PATTERN_COUNT) {
      throw new Error(`Invalid pattern for guess "${row.guess}"`);
    }
    return { guess, guessIndex, pattern: row.pattern };
  });
}

export function matchesRows(data: SolverData, guessIndex: number, parsedRows: readonly ParsedRow[]): boolean {
  for (let i = 0; i < parsedRows.length; i++) {
    const row = parsedRows[i];
    if (scoreIndexed(data, row.guessIndex, guessIndex) !== row.pattern) return false;
  }
  return true;
}

export function filterTier(data: SolverData, tier: TierId, parsedRows: readonly ParsedRow[]): number[] {
  if (parsedRows.length === 0) return data.tiers[tier].slice();
  const result: number[] = [];
  for (const candidate of data.tiers[tier]) {
    if (matchesRows(data, candidate, parsedRows)) result.push(candidate);
  }
  return result;
}

/** All accepted guesses whose exact feedback matches every row (strictly clue-respecting). */
export function consistentAllowed(data: SolverData, parsedRows: readonly ParsedRow[]): number[] {
  if (parsedRows.length === 0) return data.tiers.all.slice();
  const result: number[] = [];
  for (const candidate of data.tiers.all) {
    if (matchesRows(data, candidate, parsedRows)) result.push(candidate);
  }
  return result;
}

interface ScoreEntry {
  guessIndex: number;
  sumSquares: number;
  worstBucket: number;
}

function isBetter(a: ScoreEntry, b: ScoreEntry): boolean {
  if (a.sumSquares !== b.sumSquares) return a.sumSquares < b.sumSquares;
  if (a.worstBucket !== b.worstBucket) return a.worstBucket < b.worstBucket;
  return a.guessIndex < b.guessIndex;
}

/**
 * Rank guesses by expected remaining candidates after the guess (winning/all-green bucket counts as 0),
 * tie-breaking on the smallest worst non-green bucket, then alphabetical order.
 */
export function rankGuesses(
  data: SolverData,
  candidates: readonly number[],
  eligible: readonly number[],
  limit: number,
): RankedGuess[] {
  const n = candidates.length;
  if (n === 0 || limit <= 0) return [];

  const counts = new Int32Array(PATTERN_COUNT);
  const touched = new Int32Array(PATTERN_COUNT);
  const top: ScoreEntry[] = [];

  for (let e = 0; e < eligible.length; e++) {
    const guessIndex = eligible[e];
    let touchedCount = 0;
    for (let c = 0; c < n; c++) {
      const pattern = scoreIndexed(data, guessIndex, candidates[c]);
      if (pattern === ALL_GREEN) continue; // solved: zero candidates remain
      if (counts[pattern] === 0) touched[touchedCount++] = pattern;
      counts[pattern]++;
    }

    let sumSquares = 0;
    let worstBucket = 0;
    for (let t = 0; t < touchedCount; t++) {
      const bucket = counts[touched[t]];
      sumSquares += bucket * bucket;
      if (bucket > worstBucket) worstBucket = bucket;
      counts[touched[t]] = 0;
    }

    const entry: ScoreEntry = { guessIndex, sumSquares, worstBucket };
    if (top.length < limit) {
      top.push(entry);
      if (top.length === limit) top.sort((a, b) => (isBetter(a, b) ? -1 : isBetter(b, a) ? 1 : 0));
    } else if (isBetter(entry, top[top.length - 1])) {
      let pos = top.length - 1;
      while (pos > 0 && isBetter(entry, top[pos - 1])) {
        top[pos] = top[pos - 1];
        pos--;
      }
      top[pos] = entry;
    }
  }

  top.sort((a, b) => (isBetter(a, b) ? -1 : isBetter(b, a) ? 1 : 0));
  const words = data.words;
  return top.map((entry) => ({
    word: words[entry.guessIndex],
    guessIndex: entry.guessIndex,
    expectedRemaining: entry.sumSquares / n,
    worstBucket: entry.worstBucket,
  }));
}

/**
 * Endgame safeguard for Hard mode on the curated and Olson tiers. At most five guesses are left
 * and there are more candidates than guesses: walk the expected-remaining leaders, proving with an
 * exact bounded search that every non-green bucket of a guess can still be finished within the
 * remaining guesses. The first proven-safe guess is recommended. If the work budget runs out, the
 * normal top pick is used. The 14,855-word All-legal tier skips this search: it is a stress tier
 * where exact endgame proofs do not finish in interactive time.
 */
export const GUARD_MAX_REMAINING = 5;
export const GUARD_SCAN_LIMIT = 240;
export const GUARD_WORK_LIMIT = 20_000_000;

interface GuardContext {
  data: SolverData;
  /** Exact-search result per (remaining guesses, clues); 0 = known losing. */
  memo: Map<string, number>;
  work: number;
  workLimit: number;
}

function partitionCandidates(
  data: SolverData,
  guessIndex: number,
  candidates: readonly number[],
  ctx: GuardContext,
): [Pattern, number[]][] {
  const buckets = new Map<Pattern, number[]>();
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const pattern = scoreIndexed(data, guessIndex, c);
    ctx.work++;
    if (pattern === ALL_GREEN) continue;
    let bucket = buckets.get(pattern);
    if (!bucket) {
      bucket = [];
      buckets.set(pattern, bucket);
    }
    bucket.push(c);
  }
  return [...buckets.entries()].sort((a, b) => a[1].length - b[1].length);
}

function canSolveExactly(
  data: SolverData,
  remainingGuesses: number,
  candidates: readonly number[],
  eligible: readonly number[],
  rowsKey: string,
  ctx: GuardContext,
): boolean {
  const n = candidates.length;
  if (n <= 1) return remainingGuesses >= 1;
  if (n <= remainingGuesses) return true;
  if (remainingGuesses <= 1) return false;
  const key = `${remainingGuesses}|${rowsKey}`;
  const cached = ctx.memo.get(key);
  if (cached !== undefined) return cached !== 0;
  if (ctx.work >= ctx.workLimit) return false;

  // Fast path: if any candidate itself splits every non-green bucket into at most r - 1 words,
  // candidate-only guessing finishes those buckets. This is O(n^2), much cheaper than ranking all
  // consistent allowed words.
  for (let i = 0; i < n; i++) {
    let ok = true;
    const buckets = partitionCandidates(data, candidates[i], candidates, ctx);
    for (let b = 0; b < buckets.length; b++) {
      if (buckets[b][1].length > remainingGuesses - 1) {
        ok = false;
        break;
      }
    }
    if (ok) {
      ctx.memo.set(key, 1);
      return true;
    }
  }

  ctx.work += eligible.length * n;
  const ranked = rankGuesses(data, candidates, eligible, eligible.length);
  const childEligible = (guessIndex: number, pattern: Pattern): number[] => {
    const out: number[] = [];
    for (let i = 0; i < eligible.length; i++) {
      const word = eligible[i];
      if (scoreIndexed(data, guessIndex, word) === pattern) out.push(word);
    }
    ctx.work += eligible.length;
    return out;
  };
  for (let i = 0; i < ranked.length; i++) {
    const guess = ranked[i];
    const buckets = partitionCandidates(data, guess.guessIndex, candidates, ctx);
    let ok = true;
    for (let b = 0; b < buckets.length; b++) {
      const [pattern, bucket] = buckets[b];
      if (bucket.length <= remainingGuesses - 1) continue;
      if (bucket.length >= n) {
        ok = false;
        break;
      }
      const word = guess.word;
      const childRowsKey = rowsKey.length > 0 ? `${rowsKey},${word}:${pattern}` : `${word}:${pattern}`;
      if (
        !canSolveExactly(
          data,
          remainingGuesses - 1,
          bucket,
          childEligible(guess.guessIndex, pattern),
          childRowsKey,
          ctx,
        )
      ) {
        ok = false;
        break;
      }
    }
    if (ok) {
      ctx.memo.set(key, guess.guessIndex + 1);
      return true;
    }
    if (ctx.work >= ctx.workLimit) return false;
  }
  ctx.memo.set(key, 0);
  return false;
}

function isExactlySafe(
  data: SolverData,
  remainingGuesses: number,
  candidates: readonly number[],
  eligible: readonly number[],
  rowsKey: string,
  guessIndex: number,
  ctx: GuardContext,
): boolean {
  const buckets = partitionCandidates(data, guessIndex, candidates, ctx);
  for (let b = 0; b < buckets.length; b++) {
    const [pattern, bucket] = buckets[b];
    if (bucket.length <= remainingGuesses - 1) continue;
    if (bucket.length >= candidates.length) return false;
    const word = data.words[guessIndex];
    const childEligible: number[] = [];
    for (let i = 0; i < eligible.length; i++) {
      const w = eligible[i];
      if (scoreIndexed(data, guessIndex, w) === pattern) childEligible.push(w);
    }
    ctx.work += eligible.length;
    const childRowsKey = rowsKey.length > 0 ? `${rowsKey},${word}:${pattern}` : `${word}:${pattern}`;
    if (!canSolveExactly(data, remainingGuesses - 1, bucket, childEligible, childRowsKey, ctx)) {
      return false;
    }
  }
  return true;
}

export interface AdviceOptions {
  /** Number of ranked guesses to return (recommendation + alternates). Defaults to 4. */
  limit?: number;
}

export function getAdvice(
  data: SolverData,
  rows: readonly Row[],
  tier: TierId,
  mode: Mode,
  options: AdviceOptions = {},
): Advice {
  const limit = options.limit ?? 4;
  const parsed = parseRows(data, rows);
  const remainingGuesses = MAX_GUESSES - parsed.length;

  const candidatesByTier: Record<TierId, number> = {
    curated: 0,
    all: 0,
    olson: 0,
  };
  for (const id of TIER_IDS) candidatesByTier[id] = filterTier(data, id, parsed).length;

  const activeCandidates = filterTier(data, tier, parsed);
  const feedbackImpossible = candidatesByTier.all === 0;
  const noCandidates = activeCandidates.length === 0;

  if (feedbackImpossible || noCandidates || remainingGuesses <= 0) {
    return {
      tier,
      mode,
      rowsUsed: parsed.length,
      remainingGuesses,
      candidatesByTier,
      recommendation: null,
      alternates: [],
      noCandidates: !feedbackImpossible && noCandidates,
      feedbackImpossible,
    };
  }

  if (activeCandidates.length === 1) {
    const guessIndex = activeCandidates[0];
    return {
      tier,
      mode,
      rowsUsed: parsed.length,
      remainingGuesses,
      candidatesByTier,
      recommendation: { word: data.words[guessIndex], guessIndex, expectedRemaining: 0, worstBucket: 0 },
      alternates: [],
      noCandidates: false,
      feedbackImpossible: false,
    };
  }

  const eligible = mode === 'hard' ? consistentAllowed(data, parsed) : data.tiers.all;
  const candidateOnly = activeCandidates.length <= remainingGuesses;
  const pool = candidateOnly ? activeCandidates : eligible;

  let ranked: RankedGuess[] | null = null;
  if (mode === 'hard' && tier !== 'all' && !candidateOnly && remainingGuesses >= 2 && remainingGuesses <= GUARD_MAX_REMAINING) {
    const scanCount = Math.min(pool.length, Math.max(GUARD_SCAN_LIMIT, limit));
    const scanRanked = rankGuesses(data, activeCandidates, pool, scanCount);
    const ctx: GuardContext = { data, memo: new Map(), work: 0, workLimit: GUARD_WORK_LIMIT };
    const rowsKey = parsed.map((row) => `${row.guess}:${row.pattern}`).join(',');
    for (let i = 0; i < scanCount; i++) {
      if (ctx.work >= ctx.workLimit) break;
      const candidate = scanRanked[i];
      if (isExactlySafe(data, remainingGuesses, activeCandidates, eligible, rowsKey, candidate.guessIndex, ctx)) {
        ranked = [candidate, ...scanRanked.filter((entry) => entry.guessIndex !== candidate.guessIndex)].slice(0, limit);
        break;
      }
    }
  }
  if (!ranked) ranked = rankGuesses(data, activeCandidates, pool, limit);

  return {
    tier,
    mode,
    rowsUsed: parsed.length,
    remainingGuesses,
    candidatesByTier,
    recommendation: ranked[0] ?? null,
    alternates: ranked.slice(1),
    noCandidates: false,
    feedbackImpossible: false,
  };
}

/** Could `word` be the answer to every row exactly as coloured? (Strict clue consistency.) */
export function isStrictlyConsistent(word: string, rows: readonly Row[]): boolean {
  const guess = normalizeWord(word);
  if (!/^[a-z]{5}$/.test(guess)) return false;
  for (const row of rows) {
    if (scoreWord(normalizeWord(row.guess), guess) !== row.pattern) return false;
  }
  return true;
}

/**
 * Official Hard Mode acceptance rule: every revealed green stays in its position, and the guess
 * contains at least the revealed count (green + yellow) of every letter. Grey tiles add no rule.
 */
export function isOfficialHardLegal(rows: readonly Row[], word: string): boolean {
  const guess = normalizeWord(word);
  if (!/^[a-z]{5}$/.test(guess)) return false;
  const required = new Map<string, number>();
  const wordCounts = new Map<string, number>();
  for (const ch of guess) wordCounts.set(ch, (wordCounts.get(ch) ?? 0) + 1);

  for (const row of rows) {
    const previous = normalizeWord(row.guess);
    const revealed = new Map<string, number>();
    for (let i = 0; i < 5; i++) {
      const tile = tileAt(row.pattern, i);
      if (tile === 2 && guess[i] !== previous[i]) return false;
      if (tile !== 0) {
        const ch = previous[i];
        revealed.set(ch, (revealed.get(ch) ?? 0) + 1);
      }
    }
    for (const [ch, count] of revealed) {
      if ((wordCounts.get(ch) ?? 0) < count) return false;
      if ((required.get(ch) ?? 0) < count) required.set(ch, count);
    }
  }
  return true;
}
