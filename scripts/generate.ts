import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSolverData, rankGuesses, TIER_IDS } from '../src/lib/solver.ts';
import type { TierId } from '../src/lib/solver.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const GENERATED = path.join(ROOT, 'src', 'generated');
const WORD_RE = /^[a-z]{5}$/;

/** Hard-mode curated openers whose every first-guess bucket has a <=6 continuation. */
const HARD_CURATED_OPENERS = ['clamp', 'cramp', 'clasp', 'scalp'];

export interface ObservedAnswer {
  date: string;
  solution: string;
}

export interface SnapshotMeta {
  generatedAt: string;
  observedThrough: string | null;
  counts: Record<string, number>;
  sources: Record<string, string>;
}

export function readLines(file: string): string[] {
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line.length > 0);
}

function sortedUnique(name: string, words: readonly string[]): string[] {
  const set = new Set<string>();
  for (const raw of words) {
    const word = raw.trim().toLowerCase();
    if (!WORD_RE.test(word)) throw new Error(`${name}: invalid word "${raw}"`);
    set.add(word);
  }
  return [...set].sort();
}

function readObserved(): ObservedAnswer[] {
  const file = path.join(DATA, 'observed-answers.json');
  if (!fs.existsSync(file)) return [];
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  const list = Array.isArray(raw) ? raw : (raw as { answers?: unknown }).answers;
  if (!Array.isArray(list)) throw new Error('observed-answers.json: expected an array');
  const out: ObservedAnswer[] = [];
  for (const item of list) {
    const date = String((item as ObservedAnswer).date);
    const solution = String((item as ObservedAnswer).solution).toLowerCase();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`observed-answers.json: bad date "${date}"`);
    if (!WORD_RE.test(solution)) throw new Error(`observed-answers.json: bad solution for ${date}`);
    out.push({ date, solution });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export interface GenerationResult {
  allowedGuesses: string[];
  curated: string[];
  olson: string[];
  observed: ObservedAnswer[];
}

export function loadWordSets(): GenerationResult {
  const observed = readObserved();
  const allowed = sortedUnique('allowed-guesses.txt', readLines(path.join(DATA, 'allowed-guesses.txt')));
  const olson = sortedUnique('original-answers.txt', readLines(path.join(DATA, 'original-answers.txt')));
  const wordlebot = sortedUnique('wordlebot-answers.txt', readLines(path.join(DATA, 'wordlebot-answers.txt')));
  const curated = sortedUnique('curated', [...wordlebot, ...observed.map((entry) => entry.solution)]);

  // Every answer ever used by the game must be an accepted guess. If a community list lags behind
  // the observed history (or a curated list has a word the guess list missed), include it as a guess.
  const guessSet = new Set(allowed);
  const missing = new Set<string>();
  for (const word of [...curated, ...olson]) if (!guessSet.has(word)) missing.add(word);
  const allGuesses = missing.size > 0 ? sortedUnique('allowed-guesses.txt', [...allowed, ...missing]) : allowed;
  if (missing.size > 0) {
    console.warn(`Added ${missing.size} tier word(s) missing from the accepted-guess list: ${[...missing].join(', ')}`);
  }

  return { allowedGuesses: allGuesses, curated, olson, observed };
}

export function generate(openersOnly = false): GenerationResult {
  const sets = loadWordSets();
  fs.mkdirSync(GENERATED, { recursive: true });
  const existingSnapshot = fs.existsSync(path.join(DATA, 'snapshot.json'))
    ? (JSON.parse(fs.readFileSync(path.join(DATA, 'snapshot.json'), 'utf8')) as SnapshotMeta)
    : null;
  const lastObserved = sets.observed.length > 0 ? sets.observed[sets.observed.length - 1].date : null;

  if (!openersOnly) {
    fs.writeFileSync(
      path.join(GENERATED, 'word-data.json'),
      JSON.stringify({
        snapshot: { observedThrough: lastObserved },
        allowedGuesses: sets.allowedGuesses,
        curated: sets.curated,
        olson: sets.olson,
      }) + '\n',
    );
    console.log(
      `word-data.json: ${sets.allowedGuesses.length} accepted guesses, curated ${sets.curated.length}, olson ${sets.olson.length}`,
    );
  }

  const start = performance.now();
  const data = createSolverData({
    allowedGuesses: sets.allowedGuesses,
    curated: sets.curated,
    olson: sets.olson,
    all: sets.allowedGuesses,
  });
  type Opener = { word: string; expectedRemaining: number; worstBucket: number };
  type TierOpeners = { answerCount: number; normal: Opener[]; hard: Opener[] };
  const openers: Record<string, TierOpeners> = {};
  for (const tier of TIER_IDS satisfies readonly TierId[]) {
    const candidates = data.tiers[tier];
    const toOpener = (entry: { word: string; expectedRemaining: number; worstBucket: number }): Opener => ({
      word: entry.word,
      expectedRemaining: entry.expectedRemaining,
      worstBucket: entry.worstBucket,
    });
    const normal = rankGuesses(data, candidates, data.tiers.all, 10).map(toOpener);
    let hard = normal;
    if (tier === 'curated') {
      // The standard expected-best opener (roate) has branches that cannot be finished in five
      // strict Hard-mode guesses. These four openers (in recommended-first order) were each
      // exhaustively simulated against the curated tier with the live Hard-mode policy: every
      // answer is solved in <=6. clamp is first because the live endgame guard resolves its
      // branches fastest.
      const allRanked = rankGuesses(data, candidates, data.tiers.all, data.tiers.all.length);
      hard = HARD_CURATED_OPENERS.map((word) => {
        const entry = allRanked.find((item) => item.word === word);
        if (!entry) throw new Error(`Hard opener "${word}" is not an accepted guess`);
        return toOpener(entry);
      });
    }
    openers[tier] = { answerCount: candidates.length, normal, hard };
    console.log(
      `openers ${tier}: normal ${normal[0]?.word} (avg remaining ${normal[0]?.expectedRemaining.toFixed(4)}), hard ${hard[0]?.word}`,
    );
  }
  fs.writeFileSync(
    path.join(GENERATED, 'openers.json'),
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      tiers: openers,
    }) + '\n',
  );
  console.log(`openers.json written in ${((performance.now() - start) / 1000).toFixed(1)}s`);

  if (!openersOnly) {
    fs.writeFileSync(
      path.join(DATA, 'snapshot.json'),
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          observedThrough: lastObserved,
          counts: {
            allowedGuesses: sets.allowedGuesses.length,
            curated: sets.curated.length,
            olson: sets.olson.length,
            observedEntries: sets.observed.length,
            observedUnique: new Set(sets.observed.map((entry) => entry.solution)).size,
          },
          sources: existingSnapshot?.sources ?? {},
        } satisfies SnapshotMeta,
        null,
        2,
      ) + '\n',
    );
  }
  return sets;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  generate(process.argv.includes('--openers-only'));
}
