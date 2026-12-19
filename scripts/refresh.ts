import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generate } from './generate.ts';
import type { ObservedAnswer, SnapshotMeta } from './generate.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');

const FIRST_PUZZLE_DATE = '2021-06-19';
const WORDLEBOT_ANSWERS_URL =
  'https://raw.githubusercontent.com/WordGamesBot/wordgamesbot.github.io/main/WordLists/NYT/Answers_with_ED.js';
const WORDLEBOT_WORDS_URL =
  'https://raw.githubusercontent.com/WordGamesBot/wordgamesbot.github.io/main/WordLists/NYT/Words.js';
const TABATKINS_WORDS_URL = 'https://raw.githubusercontent.com/tabatkins/wordle-list/main/words';
const OLSON_ORIGINAL_URL = 'https://jonathanolson.net/wordle-solver/data/targetWords.js';
const NYT_URL = (date: string) => `https://www.nytimes.com/svc/wordle/v2/${date}.json`;
const USER_AGENT = 'wordle-solver-refresh/1.0 (static Wordle advisor; word-list maintenance)';
const WORD_RE = /^[a-z]{5}$/;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class FetchError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.retryable = retryable;
  }
}

async function fetchText(url: string, retries = 3, timeoutMs = 12000): Promise<string> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) return await response.text();
      const retryable = response.status >= 500 || response.status === 429;
      throw new FetchError(`${url}: HTTP ${response.status}`, retryable);
    } catch (error) {
      lastError = error;
      const retryable = error instanceof FetchError ? error.retryable : true;
      if (!retryable || attempt === retries) break;
      await sleep(250 * 2 ** attempt);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** Pull the quoted lowercase/uppercase words out of a JS `[ "ABACK", ... ]` array file. */
function parseJsWordArray(text: string): string[] {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start === -1 || end === -1 || end < start) throw new Error('Expected a JS array literal');
  const body = text.slice(start + 1, end);
  const words: string[] = [];
  for (const match of body.matchAll(/["']([A-Za-z]+)["']/g)) words.push(match[1].toLowerCase());
  return words;
}

function validateWordList(name: string, words: string[], min: number, max: number): string[] {
  const unique = [...new Set(words)];
  if (unique.length !== words.length) throw new Error(`${name}: contains duplicate words`);
  if (unique.length < min || unique.length > max) {
    throw new Error(`${name}: implausible word count ${unique.length} (expected ${min}..${max})`);
  }
  for (const word of unique) if (!WORD_RE.test(word)) throw new Error(`${name}: invalid word "${word}"`);
  return unique.sort();
}

function writeLines(file: string, words: readonly string[]): void {
  fs.writeFileSync(file, words.join('\n') + '\n');
}

function todayInNewYork(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function readExistingObserved(): Map<string, string> {
  const file = path.join(DATA, 'observed-answers.json');
  const map = new Map<string, string>();
  if (!fs.existsSync(file)) return map;
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as ObservedAnswer[];
  for (const entry of parsed) map.set(entry.date, entry.solution.toLowerCase());
  return map;
}

function readExistingLines(file: string): string[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line.length > 0);
}

async function fetchCuratedAnswers(): Promise<string[] | null> {
  try {
    const text = await fetchText(WORDLEBOT_ANSWERS_URL);
    return validateWordList('WordGamesBot WordleBot answers', parseJsWordArray(text), 2315, 6000);
  } catch (error) {
    console.warn(`WARN curated answers refresh failed, keeping vendored snapshot: ${(error as Error).message}`);
    return null;
  }
}

async function fetchAllowedGuesses(): Promise<string[] | null> {
  try {
    const text = await fetchText(WORDLEBOT_WORDS_URL);
    return validateWordList('WordGamesBot accepted guesses', parseJsWordArray(text), 10000, 20000);
  } catch (error) {
    console.warn(`WARN WordGamesBot guess list failed, trying wordle-list mirror: ${(error as Error).message}`);
  }
  try {
    const text = await fetchText(TABATKINS_WORDS_URL);
    return validateWordList('wordle-list accepted guesses', text.split(/\s+/).filter(Boolean), 10000, 20000);
  } catch (error) {
    console.warn(`WARN guess list refresh failed, keeping vendored snapshot: ${(error as Error).message}`);
    return null;
  }
}

async function fetchOriginalOlson(): Promise<string[]> {
  const text = await fetchText(OLSON_ORIGINAL_URL);
  return validateWordList('Olson original answers', parseJsWordArray(text), 2315, 2315);
}

/**
 * Refresh data snapshots from the public sources. Never requests a NYT date after "today" in
 * America/New_York, so the ~6-week window of future answers the endpoint publishes is never read.
 */
export async function refresh(): Promise<void> {
  const end = todayInNewYork();
  const existingObserved = readExistingObserved();

  const dates: string[] = [];
  for (let date = FIRST_PUZZLE_DATE; date <= end; date = addDays(date, 1)) dates.push(date);

  // Fetch missing dates and the last three known dates (cheap overlap catches late corrections).
  const recentStart = addDays(end, -2);
  const toFetch = dates.filter((date) => !existingObserved.has(date) || date >= recentStart);
  console.log(`NYT answers: ${toFetch.length} date(s) to fetch (${FIRST_PUZZLE_DATE}..${end}, missing + last 3 days)`);

  const merged = new Map(existingObserved);
  const failures: string[] = [];
  let completed = 0;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(8, toFetch.length) }, async () => {
    while (cursor < toFetch.length) {
      const date = toFetch[cursor++];
      try {
        const text = await fetchText(NYT_URL(date), 4, 12000);
        const payload = JSON.parse(text) as { solution?: unknown; print_date?: unknown; status?: unknown };
        const solution = typeof payload.solution === 'string' ? payload.solution.toLowerCase() : '';
        if (payload.print_date !== date || !WORD_RE.test(solution)) {
          throw new Error(`unexpected payload for ${date}: ${text.slice(0, 120)}`);
        }
        merged.set(date, solution);
        completed++;
        if (completed % 250 === 0) console.log(`  fetched ${completed}/${toFetch.length}`);
      } catch (error) {
        const message = `NYT ${date}: ${(error as Error).message}`;
        if (existingObserved.has(date)) {
          console.warn(`WARN keeping previous answer for ${date}: ${(error as Error).message}`);
        } else {
          failures.push(message);
        }
      }
    }
  });
  await Promise.all(workers);

  if (failures.length > 0) {
    console.error(`Refresh aborted: ${failures.length} answer date(s) could not be fetched and nothing was written.`);
    for (const failure of failures.slice(0, 20)) console.error(`  ${failure}`);
    if (failures.length > 20) console.error(`  ...and ${failures.length - 20} more`);
    process.exitCode = 1;
    return;
  }

  const observed: ObservedAnswer[] = [...merged.entries()]
    .filter(([date]) => date >= FIRST_PUZZLE_DATE && date <= end)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, solution]) => ({ date, solution }));
  for (const date of dates) {
    if (!merged.has(date)) {
      console.error(`Refresh aborted: missing answer for ${date}; nothing was written.`);
      process.exitCode = 1;
      return;
    }
  }

  const curated = await fetchCuratedAnswers();
  const allowed = await fetchAllowedGuesses();
  if (!fs.existsSync(path.join(DATA, 'original-answers.txt'))) {
    writeLines(path.join(DATA, 'original-answers.txt'), await fetchOriginalOlson());
  }

  if (curated) writeLines(path.join(DATA, 'wordlebot-answers.txt'), curated);
  if (allowed) writeLines(path.join(DATA, 'allowed-guesses.txt'), allowed);
  fs.writeFileSync(path.join(DATA, 'observed-answers.json'), JSON.stringify(observed) + '\n');

  const previousSnapshot = fs.existsSync(path.join(DATA, 'snapshot.json'))
    ? (JSON.parse(fs.readFileSync(path.join(DATA, 'snapshot.json'), 'utf8')) as SnapshotMeta)
    : null;
  const snapshot: SnapshotMeta = {
    generatedAt: new Date().toISOString(),
    observedThrough: end,
    counts: previousSnapshot?.counts ?? {},
    sources: {
      nytAnswers: 'https://www.nytimes.com/svc/wordle/v2/YYYY-MM-DD.json (dates <= today, America/New_York)',
      curatedAnswers: WORDLEBOT_ANSWERS_URL,
      allowedGuesses: WORDLEBOT_WORDS_URL,
      allowedGuessesFallback: TABATKINS_WORDS_URL,
      olsonOriginalAnswers: OLSON_ORIGINAL_URL,
    },
  };
  fs.writeFileSync(path.join(DATA, 'snapshot.json'), JSON.stringify(snapshot, null, 2) + '\n');

  console.log(`Data refreshed: ${observed.length} observed answers through ${end}. Regenerating bundles and openers...`);
  generate();
  console.log('Refresh complete.');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  refresh().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
