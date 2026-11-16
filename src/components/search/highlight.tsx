import type { ReactNode } from "react";
import { SEARCH_MARK_END, SEARCH_MARK_START } from "../../lib/types";

const MARK_CLASS = "rounded-[3px] bg-accent-soft px-px font-semibold text-accent-text";

/** Highlights code point ranges of `text` (as returned by the search backend). */
export function highlightRanges(text: string, ranges: [number, number][]): ReactNode {
  if (!ranges.length) return text;
  const chars = Array.from(text);
  const parts: ReactNode[] = [];
  let cursor = 0;
  ranges.forEach(([start, end], i) => {
    if (start > cursor) parts.push(chars.slice(cursor, start).join(""));
    parts.push(
      <mark key={i} className={MARK_CLASS}>
        {chars.slice(start, end).join("")}
      </mark>,
    );
    cursor = end;
  });
  if (cursor < chars.length) parts.push(chars.slice(cursor).join(""));
  return parts;
}

/** Strips markdown noise and squashes whitespace so a snippet reads as one line of prose. */
function cleanSnippet(snippet: string): string {
  return snippet
    .replace(/```\w*/g, " ")
    .replace(/(\*\*|__|`|^#+\s|\n#+\s)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Renders a snippet whose matches are wrapped in the search mark characters. */
export function highlightSnippet(snippet: string): ReactNode {
  const pattern = new RegExp(`${SEARCH_MARK_START}(.*?)${SEARCH_MARK_END}`, "g");
  const parts: ReactNode[] = [];
  let cursor = 0;
  const text = cleanSnippet(snippet);
  for (const match of text.matchAll(pattern)) {
    if (match.index > cursor) parts.push(text.slice(cursor, match.index));
    parts.push(
      <mark key={match.index} className={MARK_CLASS}>
        {match[1]}
      </mark>,
    );
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}
