/**
 * Turns a meeting's free-text "Next steps" into follow-up SUGGESTIONS (pure,
 * deterministic; no AI). A suggestion is an editable draft, never a
 * commitment: nothing is created until the user confirms it, and the meeting
 * text itself is never changed.
 *
 * Rules:
 * - Line endings: \r\n and \r are treated as \n.
 * - List items start with a recognized marker, which is removed: bullets
 *   (- * • ‣ ◦ ▪ + – —), numbers ("1." "1)" "(1)"), single lower-case
 *   letters ("a)" "(a)"), and checkboxes ("[ ]" "[x]", alone or after a
 *   bullet). Only the marker is removed; the rest of the line is kept as typed.
 * - A checked checkbox is reported (`checkedInSource`) but means nothing
 *   else: suggestions are never "completed" because of the source text.
 * - An indented line that is not a list item continues the item above it.
 * - Every other non-empty line is its own suggestion (so unstructured text
 *   works one line or paragraph at a time).
 * - A line ending in ":" that is directly followed by a list item looks like
 *   a heading; it is still offered (nothing is dropped) but flagged.
 * - Suggestions that are identical after removing the marker and collapsing
 *   whitespace are merged (`occurrences` counts them). No case, accent or
 *   punctuation folding here: different wording stays separate.
 * - Titles are limited to 200 characters. A longer first line gets a
 *   shortened title (at a word boundary when possible, otherwise cut inside
 *   the word) ending in "…", `titleShortened` is set, and the complete item
 *   text goes into the description, so nothing is lost. A description over
 *   10,000 characters is kept as is: the form shows an error and the user
 *   shortens it (never truncated silently).
 */

import { LIMITS } from "@/lib/db/constants";

export type NextStepSuggestion = {
  /** Title proposal (≤ 200 characters). */
  title: string;
  /** Description proposal: continuation lines, or the full text when the title was shortened. */
  description: string;
  titleShortened: boolean;
  /** The source line(s) of this suggestion, markers removed (for display). */
  source: string;
  /** The source used a checked checkbox ("[x]"). Informational only. */
  checkedInSource: boolean;
  /** Looks like a heading ("Next steps:") rather than an action. */
  looksLikeHeading: boolean;
  /** How many identical items were merged into this one. */
  occurrences: number;
};

const ELLIPSIS = "…";

// Bullet, number or letter marker, optionally followed by a checkbox; or a checkbox alone.
const BULLET = String.raw`[-*•‣◦▪+–—]`;
const NUMBER = String.raw`(?:\d{1,3}[.)]|\(\d{1,3}\))`;
const LETTER = String.raw`(?:[a-z]\)|\([a-z]\))`;
const CHECKBOX = (group: string) => String.raw`\[(?<${group}>[ xX✓✔])\]`;
const MARKER = new RegExp(
  String.raw`^(?<indent>[ \t]*)(?:(?:${BULLET}|${NUMBER}|${LETTER})(?:[ \t]+${CHECKBOX("c1")})?|${CHECKBOX("c2")})(?:[ \t]+|$)`,
);

type Line = { text: string; indented: boolean; listItem: boolean; checked: boolean };

function classify(raw: string): Line {
  const match = MARKER.exec(raw);
  if (match) {
    const check = match.groups?.c1 ?? match.groups?.c2;
    return {
      text: raw.slice(match[0].length).trim(),
      indented: (match.groups?.indent ?? "").length > 0,
      listItem: true,
      checked: check !== undefined && check !== " ",
    };
  }
  return { text: raw.trim(), indented: /^[ \t]/.test(raw), listItem: false, checked: false };
}

/**
 * Shortens a title to at most `max` characters, ending in "…". Cuts at the
 * last space in the second half of the allowed length; a single long word
 * (no such space) is cut inside the word.
 */
export function shortenTitle(text: string, max: number = LIMITS.followUpTitle): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const room = max - ELLIPSIS.length;
  const head = trimmed.slice(0, room + 1);
  const space = head.lastIndexOf(" ");
  const cut = space >= Math.floor(room / 2) ? head.slice(0, space) : trimmed.slice(0, room);
  return `${cut.trimEnd()}${ELLIPSIS}`;
}

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

export function parseNextSteps(input: string | null | undefined): NextStepSuggestion[] {
  const text = (input ?? "").replace(/\r\n?/g, "\n");
  if (text.trim() === "") return [];
  const lines = text.split("\n").map(classify);

  // Group lines into items: [first line, ...continuation lines].
  type Item = { lines: string[]; checked: boolean; heading: boolean };
  const items: Item[] = [];
  let current: Item | null = null;
  let lastWasBlank = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.text === "") {
      lastWasBlank = true;
      if (line.listItem) current = null; // a bare marker ends the item
      continue;
    }
    if (!line.listItem && line.indented && current && !lastWasBlank) {
      current.lines.push(line.text);
    } else {
      const next = lines.slice(i + 1).find((l) => l.text !== "");
      const heading = !line.listItem && line.text.endsWith(":") && next?.listItem === true && lines[i + 1]?.text !== "";
      current = { lines: [line.text], checked: line.checked, heading };
      items.push(current);
    }
    lastWasBlank = false;
  }

  const merged = new Map<string, NextStepSuggestion>();
  for (const item of items) {
    const [first, ...rest] = item.lines;
    const source = item.lines.join("\n");
    const key = collapse(source);
    const existing = merged.get(key);
    if (existing) {
      existing.occurrences += 1;
      existing.checkedInSource ||= item.checked;
      continue;
    }
    const title = shortenTitle(first);
    const titleShortened = title !== first.trim();
    merged.set(key, {
      title,
      // Nothing is lost: a shortened title keeps the whole text in the description.
      description: titleShortened ? source : rest.join("\n"),
      titleShortened,
      source,
      checkedInSource: item.checked,
      looksLikeHeading: item.heading,
      occurrences: 1,
    });
  }
  return [...merged.values()];
}
