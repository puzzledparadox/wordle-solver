import './style.css';
import wordData from './generated/word-data.json';
import openersJson from './generated/openers.json';
import { ALL_GREEN, patternFromTiles, tilesFromPattern } from './lib/feedback.ts';
import type { Pattern, Tile } from './lib/feedback.ts';
import { isOfficialHardLegal, isStrictlyConsistent, MAX_GUESSES, TIER_IDS } from './lib/solver.ts';
import type { Mode, Row, TierId } from './lib/solver.ts';
import type { WorkerRequest, WorkerResponse } from './worker.ts';

interface Opener {
  word: string;
  expectedRemaining: number;
  worstBucket: number;
}

interface OpenersFile {
  tiers: Record<TierId, { answerCount: number; normal: Opener[]; hard: Opener[] }>;
}

interface DisplayGuess {
  word: string;
  expectedRemaining: number;
  worstBucket: number;
}

interface AdviceView {
  tier: TierId;
  mode: Mode;
  remainingGuesses: number;
  candidatesByTier: Record<TierId, number>;
  recommendation: DisplayGuess | null;
  alternates: DisplayGuess[];
  noCandidates: boolean;
  feedbackImpossible: boolean;
  candidates: string[];
}

interface Draft {
  letters: string;
  tiles: Tile[];
}

interface SavedState {
  rows: Row[];
  tier: TierId;
  mode: Mode;
  highContrast: boolean;
  candidatesOpen: boolean;
}

interface HardFlag {
  index: number;
  guess: string;
  kind: 'illegal' | 'waste';
}

const STORAGE_KEY = 'wordle-solver:v1';
const CANDIDATE_DISPLAY_LIMIT = 500;
const LENGTH = 5;
const TILE_STATE_NAMES = ['grey, absent', 'yellow, present in another position', 'green, correct position'];
const TILE_MARKS = ['✕', '●', '✓'];
const TIER_LABELS: Record<TierId, string> = {
  curated: 'Curated',
  all: 'All legal',
  olson: 'Olson 2022',
};

const openers = openersJson as unknown as OpenersFile;
const wordSet = new Set(wordData.allowedGuesses);
const tierLists: Record<TierId, readonly string[]> = {
  curated: wordData.curated,
  all: wordData.allowedGuesses,
  olson: wordData.olson,
};

function emptyDraft(): Draft {
  return { letters: '', tiles: [0, 0, 0, 0, 0] };
}

function formatNumber(value: number): string {
  return value.toLocaleString('en-US');
}

function formatExpected(value: number): string {
  return value.toFixed(2);
}

function loadSavedState(): SavedState {
  const fallback: SavedState = {
    rows: [],
    tier: 'curated',
    mode: 'normal',
    highContrast: false,
    candidatesOpen: false,
  };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<SavedState> | null;
    if (!parsed || typeof parsed !== 'object') return fallback;

    let rows: Row[] = [];
    if (Array.isArray(parsed.rows) && parsed.rows.length <= MAX_GUESSES) {
      const valid = parsed.rows.every(
        (row) =>
          row !== null &&
          typeof row === 'object' &&
          typeof row.guess === 'string' &&
          wordSet.has(row.guess.toLowerCase()) &&
          Number.isInteger(row.pattern) &&
          row.pattern >= 0 &&
          row.pattern < 243,
      );
      if (valid) {
        rows = (parsed.rows as Row[]).map((row) => ({
          guess: row.guess.toLowerCase(),
          pattern: row.pattern as Pattern,
        }));
      }
    }

    return {
      rows,
      tier: TIER_IDS.includes(parsed.tier as TierId) ? (parsed.tier as TierId) : fallback.tier,
      mode: parsed.mode === 'hard' ? 'hard' : 'normal',
      highContrast: parsed.highContrast === true,
      candidatesOpen: parsed.candidatesOpen === true,
    };
  } catch {
    return fallback;
  }
}

function saveState(state: SavedState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Private browsing or storage limits: the app still works for this session.
  }
}

const initial = loadSavedState();
const state = {
  rows: initial.rows,
  draft: emptyDraft(),
  tier: initial.tier,
  mode: initial.mode,
  highContrast: initial.highContrast,
  candidatesOpen: initial.candidatesOpen,
  advice: null as AdviceView | null,
  pending: false,
  requestId: 0,
  boardMessage: '',
};

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('Missing #app root');

app.innerHTML = `
  <header class="topbar">
    <h1 class="wordmark">Wordle <span>Solver</span></h1>
    <div class="topbar-actions">
      <button type="button" id="contrast-toggle" class="ghost-button" aria-pressed="false">High contrast</button>
      <button type="button" id="new-game" class="ghost-button">New game</button>
    </div>
  </header>
  <main class="layout">
    <section class="play-area" aria-label="Play area">
      <div id="board" class="board" role="group" aria-label="Guess board" tabindex="-1"></div>
      <p id="board-help" class="board-help">Type a word and press Enter. Click or activate tiles to cycle grey, yellow, green.</p>
      <p id="board-message" class="board-message" role="status" aria-live="polite"></p>
      <div id="keyboard" class="keyboard" role="group" aria-label="On-screen keyboard"></div>
    </section>
    <aside id="solver-panel" class="solver-panel" aria-label="Solver" tabindex="-1">
      <section id="recommendation-area" class="recommendation-area" aria-labelledby="recommendation-heading"></section>
      <div id="notes-area" class="notes-area"></div>
      <section id="alternates-area" class="alternates-area" aria-labelledby="alternates-heading"></section>
      <div class="panel-controls">
        <div class="control-group" role="group" aria-label="Solver mode">
          <span class="control-label">Mode</span>
          <div class="segmented">
            <button type="button" class="seg-btn" id="mode-normal" data-mode="normal" aria-pressed="true">Normal</button>
            <button type="button" class="seg-btn" id="mode-hard" data-mode="hard" aria-pressed="false">Hard</button>
          </div>
        </div>
        <div class="control-group" role="group" aria-label="Answer tier">
          <span class="control-label">Answers</span>
          <div class="tier-list">
            <button type="button" class="tier-btn" data-tier="curated" aria-pressed="true"><span>Curated</span><span class="tier-count" data-count-tier="curated"></span></button>
            <button type="button" class="tier-btn" data-tier="all" aria-pressed="false"><span>All legal</span><span class="tier-count" data-count-tier="all"></span></button>
            <button type="button" class="tier-btn" data-tier="olson" aria-pressed="false"><span>Olson 2022</span><span class="tier-count" data-count-tier="olson"></span></button>
          </div>
        </div>
      </div>
      <details id="candidates-details" class="candidates-details">
        <summary id="candidates-summary">Candidate answers</summary>
        <div id="candidates-list" class="candidates-list"></div>
      </details>
      <div id="solver-live" class="sr-only" aria-live="polite" aria-atomic="true"></div>
    </aside>
  </main>
  <footer class="credits">
    <p>
      Inspired by
      <a href="https://jonathanolson.net/wordle-solver/" target="_blank" rel="noopener noreferrer">Jonathan Olson’s Wordle Solver</a>.
      Answers are curated from the NYT Wordle puzzle endpoint
      (<code>www.nytimes.com/svc/wordle/v2/YYYY-MM-DD.json</code>),
      <a href="https://github.com/WordGamesBot/wordgamesbot.github.io" target="_blank" rel="noopener noreferrer">WordGamesBot’s WordleBot answer and guess lists</a>,
      and every observed NYT answer through <span id="observed-through">the latest refresh</span>.
      Not affiliated with The New York Times.
    </p>
    <p class="credits-small">Static, client-only advisor. No tracking, no runtime network requests. MIT licensed.</p>
  </footer>
`;

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return element as T;
}

const contrastToggle = byId<HTMLButtonElement>('contrast-toggle');
const newGameButton = byId<HTMLButtonElement>('new-game');
const boardEl = byId<HTMLDivElement>('board');
const boardMessageEl = byId<HTMLParagraphElement>('board-message');
const keyboardEl = byId<HTMLDivElement>('keyboard');
const solverPanel = byId<HTMLElement>('solver-panel');
const recommendationArea = byId<HTMLElement>('recommendation-area');
const notesArea = byId<HTMLDivElement>('notes-area');
const alternatesArea = byId<HTMLElement>('alternates-area');
const candidatesDetails = byId<HTMLDetailsElement>('candidates-details');
const candidatesSummary = byId<HTMLElement>('candidates-summary');
const candidatesList = byId<HTMLDivElement>('candidates-list');
const solverLive = byId<HTMLDivElement>('solver-live');
const observedThroughEl = byId<HTMLSpanElement>('observed-through');

const modeButtons = [...solverPanel.querySelectorAll<HTMLButtonElement>('button[data-mode]')];
const tierButtons = [...solverPanel.querySelectorAll<HTMLButtonElement>('button[data-tier]')];
const tierCountEls = new Map<TierId, HTMLElement>();
for (const tier of TIER_IDS) {
  tierCountEls.set(tier, solverPanel.querySelector<HTMLElement>(`[data-count-tier="${tier}"]`)!);
}

candidatesDetails.open = state.candidatesOpen;
observedThroughEl.textContent = wordData.snapshot.observedThrough ?? 'the latest refresh';

const mobileQuery = window.matchMedia('(max-width: 820px)');
const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

function scrollBehavior(): ScrollBehavior {
  return reducedMotionQuery.matches ? 'auto' : 'smooth';
}

function scrollToSolver(): void {
  if (!mobileQuery.matches) return;
  solverPanel.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
}

function scrollToBoard(): void {
  if (!mobileQuery.matches) return;
  boardEl.scrollIntoView({ behavior: scrollBehavior(), block: 'center' });
}

function solvedIndex(): number {
  return state.rows.findIndex((row) => row.pattern === ALL_GREEN);
}

function setMessage(message: string): void {
  state.boardMessage = message;
  boardMessageEl.textContent = message;
}

function savedSnapshot(): SavedState {
  return {
    rows: state.rows,
    tier: state.tier,
    mode: state.mode,
    highContrast: state.highContrast,
    candidatesOpen: state.candidatesOpen,
  };
}

function persist(): void {
  saveState(savedSnapshot());
}

function hardModeFlags(rows: readonly Row[]): HardFlag[] {
  const flags: HardFlag[] = [];
  for (let index = 0; index < rows.length; index++) {
    const prior = rows.slice(0, index);
    const guess = rows[index].guess;
    if (!isOfficialHardLegal(prior, guess)) {
      flags.push({ index, guess, kind: 'illegal' });
    } else if (!isStrictlyConsistent(guess, prior)) {
      flags.push({ index, guess, kind: 'waste' });
    }
  }
  return flags;
}

function toDisplayGuess(entry: DisplayGuess): DisplayGuess {
  return {
    word: entry.word,
    expectedRemaining: entry.expectedRemaining,
    worstBucket: entry.worstBucket,
  };
}

function openerCounts(): Record<TierId, number> {
  return {
    curated: openers.tiers.curated.answerCount,
    all: openers.tiers.all.answerCount,
    olson: openers.tiers.olson.answerCount,
  };
}

function buildOpenerAdvice(tier: TierId, mode: Mode): AdviceView {
  const tierOpeners = openers.tiers[tier];
  const list = tierOpeners[mode];
  return {
    tier,
    mode,
    remainingGuesses: MAX_GUESSES,
    candidatesByTier: openerCounts(),
    recommendation: list[0] ? toDisplayGuess(list[0]) : null,
    alternates: list.slice(1, 4).map(toDisplayGuess),
    noCandidates: false,
    feedbackImpossible: false,
    candidates: [...tierLists[tier]],
  };
}

function adviceFromWorker(response: WorkerResponse): AdviceView {
  const advice = response.advice;
  return {
    tier: advice.tier,
    mode: advice.mode,
    remainingGuesses: advice.remainingGuesses,
    candidatesByTier: advice.candidatesByTier,
    recommendation: advice.recommendation ? toDisplayGuess(advice.recommendation) : null,
    alternates: advice.alternates.map(toDisplayGuess),
    noCandidates: advice.noCandidates,
    feedbackImpossible: advice.feedbackImpossible,
    candidates: response.candidates,
  };
}

/* Board ------------------------------------------------------------------ */

function tileMarkup(
  letter: string,
  tile: Tile,
  row: number,
  col: number,
  disabled: boolean,
  emptyRow: boolean,
): string {
  if (emptyRow) return '<div class="tile empty" aria-hidden="true"></div>';
  const stateName = TILE_STATE_NAMES[tile];
  const label = `Row ${row + 1}, column ${col + 1}: ${letter.toUpperCase()}, ${stateName}`;
  const disabledAttr = disabled ? ' disabled' : '';
  return `<button type="button" class="tile state-${tile}" data-tile-row="${row}" data-tile-col="${col}" aria-label="${label}"${disabledAttr}><span class="tile-letter">${letter.toUpperCase()}</span><span class="mark" aria-hidden="true">${TILE_MARKS[tile]}</span></button>`;
}

function renderBoard(): void {
  const solved = solvedIndex() >= 0;
  const parts: string[] = [];

  for (let row = 0; row < MAX_GUESSES; row++) {
    if (row < state.rows.length) {
      const entry = state.rows[row];
      const tiles = tilesFromPattern(entry.pattern);
      const cells = entry.guess
        .split('')
        .map((letter, col) => tileMarkup(letter, tiles[col], row, col, solved, false))
        .join('');
      const actions = solved
        ? ''
        : `<button type="button" class="row-action" data-row-action="edit" data-row="${row}" aria-label="Edit row ${row + 1}, ${entry.guess.toUpperCase()}" title="Edit row">✎</button><button type="button" class="row-action" data-row-action="remove" data-row="${row}" aria-label="Remove row ${row + 1}, ${entry.guess.toUpperCase()}" title="Remove row">✕</button>`;
      parts.push(
        `<div class="board-row" role="group" aria-label="Row ${row + 1}, guess ${entry.guess.toUpperCase()}"><div class="row-tiles">${cells}</div><div class="row-actions">${actions}</div></div>`,
      );
    } else if (row === state.rows.length && !solved && state.rows.length < MAX_GUESSES) {
      let cells = '';
      for (let col = 0; col < LENGTH; col++) {
        if (col < state.draft.letters.length) {
          cells += tileMarkup(state.draft.letters[col], state.draft.tiles[col], row, col, false, false);
        } else {
          cells += '<div class="tile empty" aria-hidden="true"></div>';
        }
      }
      const hasDraft = state.draft.letters.length > 0;
      const actions = hasDraft
        ? `<button type="button" class="draft-action" data-draft-action="submit" aria-label="Submit guess" title="Submit guess (Enter)">✓</button><button type="button" class="draft-action" data-draft-action="clear" aria-label="Clear draft row" title="Clear draft row">✕</button>`
        : '';
      parts.push(
        `<div class="board-row draft-row" role="group" aria-label="Draft row ${row + 1}"><div class="row-tiles">${cells}</div><div class="row-actions">${actions}</div></div>`,
      );
    } else {
      const emptyTiles = '<div class="tile empty" aria-hidden="true"></div>'.repeat(LENGTH);
      parts.push(
        `<div class="board-row" role="group" aria-label="Row ${row + 1}, empty"><div class="row-tiles">${emptyTiles}</div><div class="row-actions" aria-hidden="true"></div></div>`,
      );
    }
  }

  boardEl.innerHTML = parts.join('');
  boardMessageEl.textContent = state.boardMessage;
}

const KEY_ROWS = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['enter', 'z', 'x', 'c', 'v', 'b', 'n', 'm', 'backspace'],
];

function renderKeyboard(): void {
  const known = new Map<string, Tile>();
  for (const row of state.rows) {
    const tiles = tilesFromPattern(row.pattern);
    for (let col = 0; col < LENGTH; col++) {
      const letter = row.guess[col];
      const tile = tiles[col];
      const previous = known.get(letter);
      if (previous === undefined || tile > previous) known.set(letter, tile);
    }
  }

  const solved = solvedIndex() >= 0;
  const boardFull = state.rows.length >= MAX_GUESSES;
  const draftFull = state.draft.letters.length >= LENGTH;
  const draftEmpty = state.draft.letters.length === 0;

  const rowsMarkup = KEY_ROWS.map((keys) => {
    const keysMarkup = keys
      .map((key) => {
        const isEnter = key === 'enter';
        const isBackspace = key === 'backspace';
        const isLetter = !isEnter && !isBackspace;
        const disabled = solved || boardFull || (isLetter && draftFull) || (!isLetter && draftEmpty);
        const tile = isLetter ? known.get(key) : undefined;
        const stateClass = tile === undefined ? '' : ` state-${tile}`;
        const label = isEnter ? 'Enter' : isBackspace ? '⌫' : key.toUpperCase();
        const aria = isEnter ? 'Enter guess' : isBackspace ? 'Backspace' : key.toUpperCase();
        return `<button type="button" class="key${isEnter || isBackspace ? ' key-wide' : ''}${stateClass}" data-key="${key}" aria-label="${aria}"${disabled ? ' disabled' : ''}>${label}</button>`;
      })
      .join('');
    return `<div class="keyboard-row">${keysMarkup}</div>`;
  }).join('');

  keyboardEl.innerHTML = rowsMarkup;
}

/* Draft and board actions ------------------------------------------------ */

function typeLetter(letter: string): void {
  if (solvedIndex() >= 0 || state.rows.length >= MAX_GUESSES) return;
  if (state.draft.letters.length >= LENGTH) return;
  const index = state.draft.letters.length;
  state.draft.letters += letter;
  state.draft.tiles[index] = 0;
  setMessage('');
  renderBoard();
  renderKeyboard();
}

function backspace(): void {
  if (solvedIndex() >= 0 || state.rows.length >= MAX_GUESSES) return;
  if (state.draft.letters.length === 0) return;
  const index = state.draft.letters.length - 1;
  state.draft.letters = state.draft.letters.slice(0, -1);
  state.draft.tiles[index] = 0;
  setMessage('');
  renderBoard();
  renderKeyboard();
}

function clearDraft(): void {
  if (solvedIndex() >= 0) return;
  state.draft = emptyDraft();
  setMessage('');
  renderBoard();
  renderKeyboard();
}

function submitDraft(): void {
  if (solvedIndex() >= 0) return;
  if (state.rows.length >= MAX_GUESSES) {
    setMessage('Board is full. Remove a row or start a new game.');
    return;
  }
  const word = state.draft.letters;
  if (word.length !== LENGTH) {
    setMessage('Type a 5-letter word first.');
    return;
  }
  if (!wordSet.has(word)) {
    setMessage(`“${word.toUpperCase()}” isn’t in the accepted guess list.`);
    return;
  }
  state.rows.push({ guess: word, pattern: patternFromTiles(state.draft.tiles) });
  state.draft = emptyDraft();
  setMessage('');
  persist();
  renderBoard();
  renderKeyboard();
  requestAdvice();
  scrollToSolver();
  boardEl.focus({ preventScroll: true });
}

function insertGuess(word: string): void {
  if (solvedIndex() >= 0) return;
  if (state.rows.length >= MAX_GUESSES) {
    setMessage('Board is full. Remove a row or start a new game.');
    return;
  }
  state.draft = { letters: word, tiles: [0, 0, 0, 0, 0] };
  setMessage(`“${word.toUpperCase()}” inserted. Set the tile colours, then press Enter.`);
  renderBoard();
  renderKeyboard();
  boardEl.focus({ preventScroll: true });
  scrollToBoard();
}

function cycleTile(rowIndex: number, col: number): void {
  if (solvedIndex() >= 0) return;
  if (rowIndex === state.rows.length) {
    if (col >= state.draft.letters.length) return;
    state.draft.tiles[col] = ((state.draft.tiles[col] + 1) % 3) as Tile;
    setMessage('');
    renderBoard();
    return;
  }
  const entry = state.rows[rowIndex];
  if (!entry) return;
  const tiles = tilesFromPattern(entry.pattern);
  tiles[col] = ((tiles[col] + 1) % 3) as Tile;
  entry.pattern = patternFromTiles(tiles);
  setMessage('');
  if (solvedIndex() >= 0) state.draft = emptyDraft();
  persist();
  renderBoard();
  renderKeyboard();
  requestAdvice();
}

function editRow(rowIndex: number): void {
  if (solvedIndex() >= 0) return;
  const entry = state.rows[rowIndex];
  if (!entry) return;
  state.rows.splice(rowIndex, 1);
  state.draft = { letters: entry.guess, tiles: tilesFromPattern(entry.pattern) };
  setMessage(`Editing “${entry.guess.toUpperCase()}” in the draft row.`);
  persist();
  renderBoard();
  renderKeyboard();
  requestAdvice();
  scrollToBoard();
}

function removeRow(rowIndex: number): void {
  if (solvedIndex() >= 0) return;
  const entry = state.rows[rowIndex];
  if (!entry) return;
  state.rows.splice(rowIndex, 1);
  setMessage(`Removed “${entry.guess.toUpperCase()}”.`);
  persist();
  renderBoard();
  renderKeyboard();
  requestAdvice();
}

/* Panel rendering -------------------------------------------------------- */

function renderControls(): void {
  for (const button of modeButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === state.mode));
  }
  for (const button of tierButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.tier === state.tier));
  }
  const counts = state.advice?.candidatesByTier;
  for (const tier of TIER_IDS) {
    const el = tierCountEls.get(tier);
    if (!el) continue;
    const count = counts?.[tier];
    el.textContent = count === undefined ? '…' : formatNumber(count);
  }
  contrastToggle.setAttribute('aria-pressed', String(state.highContrast));
}

function renderRecommendation(): void {
  const solved = solvedIndex();
  if (solved >= 0) {
    recommendationArea.innerHTML = `<h2 id="recommendation-heading" class="section-title">Solved</h2><p class="solved-message">Solved in ${solved + 1} ${solved === 0 ? 'guess' : 'guesses'}.</p><p class="hint">Start a new game to play again.</p>`;
    return;
  }
  if (state.pending || !state.advice) {
    recommendationArea.innerHTML = `<h2 id="recommendation-heading" class="section-title">Best next guess</h2><p class="placeholder">Thinking…</p>`;
    return;
  }
  const advice = state.advice;
  if (advice.feedbackImpossible) {
    recommendationArea.innerHTML = `<h2 id="recommendation-heading" class="section-title">Best next guess</h2><p class="placeholder">No consistent answer.</p>`;
    return;
  }
  if (advice.noCandidates) {
    recommendationArea.innerHTML = `<h2 id="recommendation-heading" class="section-title">Best next guess</h2><p class="placeholder">No ${TIER_LABELS[advice.tier]} answers fit these clues.</p>`;
    return;
  }
  if (!advice.recommendation) {
    recommendationArea.innerHTML = `<h2 id="recommendation-heading" class="section-title">Out of guesses</h2><p class="placeholder">No guesses left. Remove a row, widen the tier, or start a new game.</p>`;
    return;
  }

  const recommendation = advice.recommendation;
  const activeCount = advice.candidatesByTier[advice.tier];
  const canPlay = state.rows.length < MAX_GUESSES;
  const letters = recommendation.word
    .toUpperCase()
    .split('')
    .map((letter) => `<span class="rec-letter" aria-hidden="true">${letter}</span>`)
    .join('');
  recommendationArea.innerHTML = `
    <h2 id="recommendation-heading" class="section-title">${activeCount === 1 ? 'Only answer left' : 'Best next guess'}</h2>
    <div class="rec-row">
      <div class="rec-word" role="img" aria-label="Recommended guess ${recommendation.word.toUpperCase()}">${letters}</div>
      <button type="button" class="primary-button" id="play-recommendation" data-insert-word="${recommendation.word}"${canPlay ? '' : ' disabled'}>Play this guess</button>
    </div>
    <p class="stats">Expected left <strong>${formatExpected(recommendation.expectedRemaining)}</strong><span class="dot" aria-hidden="true">·</span>Worst case <strong>${recommendation.worstBucket}</strong></p>
    ${activeCount === 1 ? '<p class="hint">Only one candidate fits every clue.</p>' : ''}
  `;
}

function renderNotes(): void {
  if (solvedIndex() >= 0) {
    notesArea.innerHTML = '';
    return;
  }
  const parts: string[] = [];
  const advice = state.advice;
  if (!state.pending && advice) {
    if (advice.feedbackImpossible) {
      parts.push(
        `<div class="banner banner-error" role="alert"><strong>Inconsistent clues.</strong> These tile colours don’t match any accepted 5-letter answer. Check the board for a wrong colour.</div>`,
      );
    } else if (advice.noCandidates) {
      const widen =
        state.tier === 'all'
          ? ''
          : '<button type="button" class="secondary-button" id="widen-all">Widen to All legal</button>';
      parts.push(
        `<div class="banner banner-warning" role="status"><div><strong>No ${TIER_LABELS[advice.tier]} answers fit these clues.</strong> The clues may still match an answer in All legal.</div>${widen}</div>`,
      );
    }
  }
  if (state.mode === 'hard' && state.rows.length > 0) {
    const flags = hardModeFlags(state.rows);
    if (flags.length > 0) {
      const items = flags
        .map((flag) => {
          const message =
            flag.kind === 'illegal'
              ? 'not legal in official Hard Mode.'
              : 'ignores a clue already revealed (wastes known information).';
          return `<li>Row ${flag.index + 1} “${flag.guess.toUpperCase()}”: ${message}</li>`;
        })
        .join('');
      parts.push(`<div class="banner banner-warning hard-notes"><strong>Hard mode notes</strong><ul>${items}</ul></div>`);
    }
  }
  notesArea.innerHTML = parts.join('');
}

function renderAlternates(): void {
  if (solvedIndex() >= 0 || state.pending || !state.advice || state.advice.feedbackImpossible || state.advice.noCandidates) {
    alternatesArea.innerHTML = '';
    return;
  }
  const advice = state.advice;
  if (!advice.recommendation) {
    alternatesArea.innerHTML = '';
    return;
  }
  const alternates = advice.alternates.slice(0, 3);
  if (alternates.length === 0) {
    alternatesArea.innerHTML = `<h2 id="alternates-heading" class="section-title">Other good guesses</h2><p class="hint">No alternate guesses needed.</p>`;
    return;
  }
  const canPlay = state.rows.length < MAX_GUESSES;
  const buttons = alternates
    .map(
      (alternate) =>
        `<button type="button" class="alt-btn" data-insert-word="${alternate.word}"${canPlay ? '' : ' disabled'}><span class="alt-word">${alternate.word.toUpperCase()}</span><span class="alt-stats">exp ${formatExpected(alternate.expectedRemaining)} · worst ${alternate.worstBucket}</span></button>`,
    )
    .join('');
  alternatesArea.innerHTML = `<h2 id="alternates-heading" class="section-title">Other good guesses</h2><div class="alternates-list">${buttons}</div>`;
}

function renderCandidates(): void {
  const count = state.advice?.candidates.length;
  candidatesSummary.textContent = `Candidate answers${count === undefined ? '' : ` (${formatNumber(count)})`}`;
  if (!state.candidatesOpen || !state.advice) {
    candidatesList.innerHTML = '';
    return;
  }
  const candidates = state.advice.candidates;
  if (candidates.length === 0) {
    candidatesList.innerHTML = '<p class="hint">No candidates in this tier.</p>';
    return;
  }
  const shown = candidates.slice(0, CANDIDATE_DISPLAY_LIMIT);
  const grid = shown.map((word) => `<span class="candidate-word">${word}</span>`).join('');
  const more =
    candidates.length > shown.length
      ? `<p class="more-note">Showing first ${formatNumber(shown.length)} of ${formatNumber(candidates.length)}.</p>`
      : '';
  candidatesList.innerHTML = `<div class="candidate-grid">${grid}</div>${more}`;
}

let lastAnnouncement = '';

function solverAnnouncement(): string {
  const solved = solvedIndex();
  if (solved >= 0) return `Solved in ${solved + 1} ${solved === 0 ? 'guess' : 'guesses'}.`;
  if (state.pending) return '';
  const advice = state.advice;
  if (!advice) return '';
  if (advice.feedbackImpossible) return 'Inconsistent clues: no accepted answer matches.';
  if (advice.noCandidates) return `No ${TIER_LABELS[advice.tier]} answers match these clues.`;
  if (!advice.recommendation) return 'No guesses left.';
  const parts = [
    `Recommended guess ${advice.recommendation.word.toUpperCase()}. Expected left ${formatExpected(advice.recommendation.expectedRemaining)}, worst case ${advice.recommendation.worstBucket}.`,
  ];
  if (state.mode === 'hard') {
    const flags = hardModeFlags(state.rows);
    if (flags.length > 0) parts.push(`${flags.length} Hard mode warning${flags.length === 1 ? '' : 's'}.`);
  }
  return parts.join(' ');
}

function renderLive(): void {
  const message = solverAnnouncement();
  if (message && message !== lastAnnouncement) {
    lastAnnouncement = message;
    solverLive.textContent = message;
  }
}

function renderPanel(): void {
  solverPanel.setAttribute('aria-busy', state.pending ? 'true' : 'false');
  renderControls();
  renderRecommendation();
  renderNotes();
  renderAlternates();
  renderCandidates();
  renderLive();
}

function applyContrast(): void {
  document.body.classList.toggle('high-contrast', state.highContrast);
  contrastToggle.setAttribute('aria-pressed', String(state.highContrast));
}

/* Solver requests -------------------------------------------------------- */

const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });

worker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
  const response = event.data;
  if (response.id !== state.requestId) return;
  state.pending = false;
  state.advice = adviceFromWorker(response);
  renderPanel();
});

worker.addEventListener('error', () => {
  state.pending = false;
  state.advice = null;
  setMessage('The solver worker failed to load. Reload the page to try again.');
  renderPanel();
});

function requestAdvice(): void {
  const id = ++state.requestId;
  if (state.rows.length === 0) {
    state.pending = false;
    state.advice = buildOpenerAdvice(state.tier, state.mode);
    renderPanel();
    return;
  }
  state.pending = true;
  renderPanel();
  const request: WorkerRequest = { id, rows: state.rows, tier: state.tier, mode: state.mode };
  worker.postMessage(request);
}

function setMode(mode: Mode): void {
  if (mode === state.mode) return;
  state.mode = mode;
  persist();
  requestAdvice();
}

function setTier(tier: TierId): void {
  if (tier === state.tier) return;
  state.tier = tier;
  persist();
  requestAdvice();
}

function startNewGame(): void {
  state.requestId++;
  state.rows = [];
  state.draft = emptyDraft();
  state.pending = false;
  state.advice = buildOpenerAdvice(state.tier, state.mode);
  state.boardMessage = 'New game started.';
  lastAnnouncement = '';
  persist();
  renderBoard();
  renderKeyboard();
  renderPanel();
  boardEl.focus({ preventScroll: true });
}

function handleKeyboardKey(key: string): void {
  if (key === 'enter') {
    submitDraft();
  } else if (key === 'backspace') {
    backspace();
  } else if (key.length === 1 && key >= 'a' && key <= 'z') {
    typeLetter(key);
  }
}

/* Event listeners -------------------------------------------------------- */

contrastToggle.addEventListener('click', (event) => {
  state.highContrast = !state.highContrast;
  applyContrast();
  persist();
  if (event.detail > 0) boardEl.focus({ preventScroll: true });
});

newGameButton.addEventListener('click', () => {
  startNewGame();
});

solverPanel.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const insertButton = target.closest<HTMLButtonElement>('button[data-insert-word]');
  if (insertButton) {
    if (!insertButton.disabled) insertGuess(insertButton.dataset.insertWord ?? '');
    return;
  }
  if (target.closest('#widen-all')) {
    setTier('all');
    return;
  }
  const modeButton = target.closest<HTMLButtonElement>('button[data-mode]');
  if (modeButton) {
    setMode(modeButton.dataset.mode as Mode);
    return;
  }
  const tierButton = target.closest<HTMLButtonElement>('button[data-tier]');
  if (tierButton) {
    setTier(tierButton.dataset.tier as TierId);
  }
});

candidatesDetails.addEventListener('toggle', () => {
  state.candidatesOpen = candidatesDetails.open;
  persist();
  renderCandidates();
});

boardEl.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
  if (!target || target.disabled) return;

  if (target.dataset.tileRow !== undefined) {
    cycleTile(Number(target.dataset.tileRow), Number(target.dataset.tileCol));
  } else if (target.dataset.rowAction === 'edit') {
    editRow(Number(target.dataset.row));
  } else if (target.dataset.rowAction === 'remove') {
    removeRow(Number(target.dataset.row));
  } else if (target.dataset.draftAction === 'submit') {
    submitDraft();
  } else if (target.dataset.draftAction === 'clear') {
    clearDraft();
  }

  if (event.detail > 0) boardEl.focus({ preventScroll: true });
});

keyboardEl.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-key]');
  if (!target || target.disabled) return;
  const key = target.dataset.key ?? '';
  handleKeyboardKey(key);
  if (event.detail > 0 && key !== 'enter') boardEl.focus({ preventScroll: true });
});

window.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target as HTMLElement | null;
  const tag = target?.tagName ?? '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;

  if (event.key === 'Enter') {
    if (target?.closest('button, a, summary, input, select, textarea')) return;
    event.preventDefault();
    submitDraft();
    return;
  }
  if (event.key === 'Backspace') {
    event.preventDefault();
    backspace();
    return;
  }
  if (event.key.length === 1 && /^[a-zA-Z]$/.test(event.key)) {
    event.preventDefault();
    typeLetter(event.key.toLowerCase());
  }
});

/* Boot ------------------------------------------------------------------- */

applyContrast();
renderBoard();
renderKeyboard();
requestAdvice();
