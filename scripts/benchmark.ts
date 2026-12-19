import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ALL_GREEN } from '../src/lib/feedback.ts';
import type { Pattern } from '../src/lib/feedback.ts';
import { createSolverData, getAdvice, MAX_GUESSES, scoreIndexed } from '../src/lib/solver.ts';
import type { Advice, Mode, Row, SolverData, TierId } from '../src/lib/solver.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TIERS: TierId[] = ['curated', 'olson', 'all'];
const MODES: Mode[] = ['normal', 'hard'];

interface OpenersFile {
  tiers: Record<TierId, { normal: { word: string }[]; hard: { word: string }[] }>;
}

function loadOpeners(): OpenersFile {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'src/generated/openers.json'), 'utf8')) as OpenersFile;
}

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

export function loadData(): SolverData {
  const wd = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/generated/word-data.json'), 'utf8')) as {
    allowedGuesses: string[];
    curated: string[];
    olson: string[];
  };
  return createSolverData({
    allowedGuesses: wd.allowedGuesses,
    curated: wd.curated,
    olson: wd.olson,
    all: wd.allowedGuesses,
  });
}

export interface BenchmarkReport {
  tier: TierId;
  mode: Mode;
  answers: number;
  averageGuesses: number;
  /** distribution[g - 1] = answers solved in exactly g guesses (g = 1..6). */
  distribution: number[];
  failures: number;
  worstCase: number;
  /** How many board states the policy visited. */
  states: number;
  /** Slowest non-root state advice call (the root opening ranking is precomputed in the app). */
  slowestStateMs: number;
  overTimeBudget: number;
  failureSamples: { answer: string; rows: Row[]; candidatesLeft: number }[];
  elapsedMs: number;
}

export interface BenchmarkOptions {
  onAdvice?: (state: { rows: Row[]; elapsedMs: number; candidates: number }) => void;
  timeBudgetMs?: number;
  firstGuess?: string;
}

/**
 * Walk the policy's decision tree from the empty board. Each state is solved once; targets in a
 * feedback bucket share the rest of the path, so this covers every answer in the tier.
 */
export function simulate(
  data: SolverData,
  tier: TierId,
  mode: Mode,
  options: BenchmarkOptions = {},
): BenchmarkReport {
  const started = performance.now();
  const openers = loadOpeners();
  const distribution = [0, 0, 0, 0, 0, 0];
  const failures: { answer: string; rows: Row[]; candidatesLeft: number }[] = [];
  let states = 0;
  let slowestStateMs = 0;
  let overTimeBudget = 0;

  const walk = (rows: Row[], candidates: number[], guessesUsed: number): void => {
    states++;
    if (candidates.length === 1) {
      const guesses = guessesUsed + 1;
      if (guesses <= MAX_GUESSES) distribution[guesses - 1]++;
      else failures.push({ answer: data.words[candidates[0]], rows: rows.slice(), candidatesLeft: 1 });
      return;
    }
    if (guessesUsed >= MAX_GUESSES) {
      for (const idx of candidates) failures.push({ answer: data.words[idx], rows: rows.slice(), candidatesLeft: candidates.length });
      return;
    }

    let recommendation: Advice['recommendation'] = null;
    if (rows.length === 0) {
      // The app serves the precomputed opening ranking on an empty board; the simulation must use
      // the same word so the reported policy is the one users get.
      const openerWord = options.firstGuess?.toLowerCase() ?? openers.tiers[tier][mode][0]?.word;
      const guessIndex = openerWord === undefined ? undefined : data.wordIndex.get(openerWord);
      if (guessIndex === undefined) throw new Error(`Unknown first guess ${openerWord}`);
      recommendation = { word: data.words[guessIndex], guessIndex, expectedRemaining: 0, worstBucket: 0 };
    } else {
      const t0 = performance.now();
      const advice = getAdvice(data, rows, tier, mode, { limit: 1 });
      const elapsed = performance.now() - t0;
      if (elapsed > slowestStateMs) slowestStateMs = elapsed;
      if (elapsed > (options.timeBudgetMs ?? 300)) overTimeBudget++;
      options.onAdvice?.({ rows, elapsedMs: elapsed, candidates: candidates.length });
      recommendation = advice.recommendation;
    }

    if (!recommendation) {
      for (const idx of candidates) failures.push({ answer: data.words[idx], rows: rows.slice(), candidatesLeft: candidates.length });
      return;
    }

    const partitions = new Map<Pattern, number[]>();
    for (const candidate of candidates) {
      const pattern = scoreIndexed(data, recommendation.guessIndex, candidate);
      if (pattern === ALL_GREEN) {
        distribution[guessesUsed]++;
        continue;
      }
      let bucket = partitions.get(pattern);
      if (!bucket) {
        bucket = [];
        partitions.set(pattern, bucket);
      }
      bucket.push(candidate);
    }

    // Largest buckets first: timing progress is representative; result does not depend on order.
    const buckets = [...partitions.entries()].sort((a, b) => b[1].length - a[1].length);
    for (const [pattern, bucket] of buckets) {
      const nextRows = rows.concat({ guess: recommendation.word, pattern });
      if (guessesUsed + 1 >= MAX_GUESSES) {
        for (const idx of bucket) failures.push({ answer: data.words[idx], rows: nextRows, candidatesLeft: bucket.length });
        continue;
      }
      walk(nextRows, bucket, guessesUsed + 1);
    }
  };

  walk([], data.tiers[tier].slice(), 0);

  let solved = 0;
  let totalGuesses = 0;
  for (let g = 1; g <= MAX_GUESSES; g++) {
    solved += distribution[g - 1];
    totalGuesses += g * distribution[g - 1];
  }
  const answers = data.tiers[tier].length;
  return {
    tier,
    mode,
    answers,
    averageGuesses: solved > 0 ? totalGuesses / solved : Infinity,
    distribution,
    failures: failures.length,
    worstCase: failures.length > 0 ? Infinity : distribution.reduce((worst, count, i) => (count > 0 ? i + 1 : worst), 0),
    states,
    slowestStateMs,
    overTimeBudget,
    failureSamples: failures.slice(0, 12),
    elapsedMs: performance.now() - started,
  };
}

function formatReport(report: BenchmarkReport): string {
  const dist = report.distribution.map((count, i) => `${i + 1}:${((count / report.answers) * 100).toFixed(2)}%`).join('  ');
  return [
    `${report.tier} / ${report.mode}: ${report.failures === 0 ? 'ALL SOLVED <=6' : `${report.failures} FAILURES`}`,
    `  answers ${report.answers}, average ${report.averageGuesses.toFixed(4)}, worst ${report.worstCase === Infinity ? '>6' : report.worstCase}, states ${report.states}`,
    `  distribution ${dist}`,
    `  slowest non-root state ${report.slowestStateMs.toFixed(0)}ms, states over 300ms ${report.overTimeBudget}, elapsed ${(report.elapsedMs / 1000).toFixed(1)}s`,
  ].join('\n');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const tierArg = argValue('--tiers');
  const modeArg = argValue('--modes');
  const tiers = (tierArg ? tierArg.split(',') : TIERS) as TierId[];
  const modes = (modeArg ? modeArg.split(',') : MODES) as Mode[];
  const firstGuess = argValue('--first');
  const data = loadData();
  const reports: BenchmarkReport[] = [];
  for (const tier of tiers) {
    for (const mode of modes) {
      console.log(`Simulating ${tier} / ${mode}...`);
      const report = simulate(data, tier, mode, { firstGuess });
      reports.push(report);
      console.log(formatReport(report));
    }
  }
  const outArg = argValue('--out');
  if (outArg) {
    fs.writeFileSync(outArg, JSON.stringify({ generatedAt: new Date().toISOString(), reports }, null, 2) + '\n');
  }
  if (reports.some((report) => report.failures > 0)) process.exitCode = 1;
}
