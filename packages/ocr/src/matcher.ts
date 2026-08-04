import { normalizeSearchName } from '@arena-brain/shared';

export interface DictEntry {
  id: number;
  name: string;
  searchName: string;
}

export interface MatchResult {
  id: number;
  name: string;
  score: number;
  margin: number;
}

export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  const la = a.length;
  const lb = b.length;
  if (la === 0 || lb === 0) return 0;

  const window = Math.max(0, Math.floor(Math.max(la, lb) / 2) - 1);
  const aMatched = new Array<boolean>(la).fill(false);
  const bMatched = new Array<boolean>(lb).fill(false);

  let matches = 0;
  for (let i = 0; i < la; i++) {
    const lo = Math.max(0, i - window);
    const hi = Math.min(lb - 1, i + window);
    for (let j = lo; j <= hi; j++) {
      if (!bMatched[j] && a[i] === b[j]) {
        aMatched[i] = true;
        bMatched[j] = true;
        matches++;
        break;
      }
    }
  }
  if (matches === 0) return 0;

  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < la; i++) {
    if (!aMatched[i]) continue;
    while (!bMatched[k]) k++;
    if (a[i] !== b[k]) transpositions++;
    k++;
  }

  const jaro =
    (matches / la + matches / lb + (matches - transpositions / 2) / matches) / 3;

  let prefix = 0;
  const maxPrefix = Math.min(4, la, lb);
  while (prefix < maxPrefix && a[prefix] === b[prefix]) prefix++;

  return jaro + prefix * 0.1 * (1 - jaro);
}

export function tokenSetScore(a: string, b: string): number {
  const ta = new Set(a.split(/\s+/).filter((t) => t.length > 0));
  const tb = new Set(b.split(/\s+/).filter((t) => t.length > 0));
  if (ta.size === 0 && tb.size === 0) return 1;
  if (ta.size === 0 || tb.size === 0) return 0;
  let intersection = 0;
  for (const t of ta) {
    if (tb.has(t)) intersection++;
  }
  return intersection / (ta.size + tb.size - intersection);
}

const ACCEPT_SCORE = 0.75;
const ACCEPT_MARGIN = 0.1;
const JW_WEIGHT = 0.7;
const TOKEN_WEIGHT = 0.3;

export function matchText(rawOcrText: string, dict: DictEntry[]): MatchResult | null {
  const query = normalizeSearchName(rawOcrText);
  if (query.length === 0 || dict.length === 0) return null;

  // tokenSetScore is degenerate for single-token pairs (1 on exact match, else
  // 0), so the blend capped any garbled one-word name at 0.70 — below
  // ACCEPT_SCORE. ~48/225 augments and ~49/232 items are one word; when both
  // sides are single-token, plain Jaro-Winkler is the whole score instead.
  const querySingleToken = !query.includes(' ');
  let best: DictEntry | null = null;
  let bestScore = -1;
  let secondScore = -1;
  for (const entry of dict) {
    const jw = jaroWinkler(query, entry.searchName);
    const score =
      querySingleToken && !entry.searchName.includes(' ')
        ? jw
        : JW_WEIGHT * jw + TOKEN_WEIGHT * tokenSetScore(query, entry.searchName);
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      best = entry;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }
  if (best === null) return null;

  const margin = dict.length === 1 ? bestScore : bestScore - secondScore;
  if (bestScore < ACCEPT_SCORE || margin < ACCEPT_MARGIN) return null;
  return { id: best.id, name: best.name, score: bestScore, margin };
}
