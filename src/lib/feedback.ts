export const WORD_LENGTH = 5;

/** 0 = grey/absent, 1 = yellow/present, 2 = green/correct. */
export type Tile = 0 | 1 | 2;

/** Base-3 encoded feedback; position i (left to right) is digit i, least significant first. */
export type Pattern = number;

export const POW3 = [1, 3, 9, 27, 81] as const;
export const PATTERN_COUNT = 243;
export const ALL_GREEN: Pattern = 242;
export const ALL_GREY: Pattern = 0;
export const LENGTH = 5;

export function tileAt(pattern: Pattern, position: number): Tile {
  return (Math.floor(pattern / POW3[position]) % 3) as Tile;
}

export function patternFromTiles(tiles: readonly Tile[]): Pattern {
  let pattern = 0;
  for (let i = 0; i < LENGTH; i++) pattern += tiles[i] * POW3[i];
  return pattern;
}

export function tilesFromPattern(pattern: Pattern): Tile[] {
  const tiles: Tile[] = [];
  for (let i = 0; i < LENGTH; i++) tiles.push(tileAt(pattern, i));
  return tiles;
}

/** Digit string in board order, e.g. "01220" (0 grey, 1 yellow, 2 green). */
export function patternToString(pattern: Pattern): string {
  let out = '';
  for (let i = 0; i < LENGTH; i++) out += tileAt(pattern, i);
  return out;
}

export function patternFromString(text: string): Pattern {
  if (!/^[012]{5}$/.test(text)) throw new Error(`Invalid pattern string: ${text}`);
  let pattern = 0;
  for (let i = 0; i < LENGTH; i++) pattern += Number(text[i]) * POW3[i];
  return pattern;
}

/** Simple reference implementation of Wordle's feedback rules, including duplicate letters. */
export function scoreWord(guess: string, answer: string): Pattern {
  const g = guess.toLowerCase();
  const a = answer.toLowerCase();
  if (g.length !== LENGTH || a.length !== LENGTH) throw new Error('Words must be five letters');
  const remaining: Record<string, number> = {};
  for (const ch of a) remaining[ch] = (remaining[ch] ?? 0) + 1;

  const tiles: Tile[] = [0, 0, 0, 0, 0];
  for (let i = 0; i < LENGTH; i++) {
    if (g[i] === a[i]) {
      tiles[i] = 2;
      remaining[g[i]]--;
    }
  }
  for (let i = 0; i < LENGTH; i++) {
    if (tiles[i] === 2) continue;
    const ch = g[i];
    if ((remaining[ch] ?? 0) > 0) {
      tiles[i] = 1;
      remaining[ch]--;
    }
  }
  return patternFromTiles(tiles);
}
