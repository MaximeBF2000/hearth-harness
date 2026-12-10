/**
 * Fuzzy matching for pickers (`@file`, `$skill`): the query's characters must
 * appear in order. Scoring favors consecutive runs, matches at word starts
 * (after `/`, `-`, `_`, `.`, space or a lower→upper case change) and matches in
 * the file name over its folders, and shorter candidates.
 */

export interface FuzzyMatch {
  score: number;
  /** Indices of the matched characters in the candidate. */
  positions: number[];
}

const SEPARATORS = new Set(["/", "\\", "-", "_", ".", " "]);

function isWordStart(text: string, i: number): boolean {
  if (i === 0) return true;
  const prev = text[i - 1];
  if (SEPARATORS.has(prev)) return true;
  return prev === prev.toLowerCase() && text[i] !== text[i].toLowerCase();
}

export function fuzzyMatch(query: string, candidate: string): FuzzyMatch | null {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return { score: 0, positions: [] };
  const lower = candidate.toLowerCase();
  const nameStart = Math.max(candidate.lastIndexOf("/"), candidate.lastIndexOf("\\")) + 1;

  // Greedy forward pass, then tighten from the end so matches hug the file name.
  const positions: number[] = [];
  let from = 0;
  for (const ch of q) {
    const at = lower.indexOf(ch, from);
    if (at < 0) return null;
    positions.push(at);
    from = at + 1;
  }
  let limit = lower.length;
  for (let k = q.length - 1; k >= 0; k--) {
    const at = lower.lastIndexOf(q[k], limit - 1);
    if (at < positions[k]) break;
    positions[k] = at;
    limit = at;
  }

  let score = 0;
  positions.forEach((p, k) => {
    score += 1;
    if (k > 0 && positions[k - 1] === p - 1) score += 5;
    if (isWordStart(candidate, p)) score += 4;
    if (p >= nameStart) score += 2;
  });
  if (lower.slice(nameStart).startsWith(q)) score += 10;
  if (lower === q || lower.slice(nameStart) === q) score += 20;
  score -= candidate.length * 0.05;
  return { score, positions };
}

/** Best matches first. Without a query, the original order is kept. */
export function fuzzyFilter<T>(query: string, items: T[], key: (item: T) => string, limit: number): { item: T; match: FuzzyMatch }[] {
  const out: { item: T; match: FuzzyMatch }[] = [];
  for (const item of items) {
    const match = fuzzyMatch(query, key(item));
    if (match) out.push({ item, match });
  }
  if (query.trim()) out.sort((a, b) => b.match.score - a.match.score);
  return out.slice(0, limit);
}
