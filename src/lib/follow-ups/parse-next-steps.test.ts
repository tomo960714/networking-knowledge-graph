/**
 * Deterministic next-steps parsing: markers, checkboxes, continuation lines,
 * line endings, unstructured text, long titles and words, merging of
 * identical items only, and no silent loss of source text. Fictional text.
 */
import { describe, expect, it } from "vitest";
import { LIMITS } from "@/lib/db/constants";
import { parseNextSteps, shortenTitle } from "./parse-next-steps";

const titles = (text: string) => parseNextSteps(text).map((s) => s.title);

describe("parseNextSteps", () => {
  it("returns nothing for empty, missing or blank text", () => {
    expect(parseNextSteps("")).toEqual([]);
    expect(parseNextSteps(null)).toEqual([]);
    expect(parseNextSteps(undefined)).toEqual([]);
    expect(parseNextSteps("  \n\t\n  ")).toEqual([]);
  });

  it("reads common bullet markers and removes only the marker", () => {
    expect(titles("- Email Priya the deck\n* Book a call\n• Send CV (v2)!\n+ Ask about Q3?\n– Read the paper\n— Draft notes")).toEqual([
      "Email Priya the deck", "Book a call", "Send CV (v2)!", "Ask about Q3?", "Read the paper", "Draft notes",
    ]);
  });

  it("reads numbered and lettered lists", () => {
    expect(titles("1. First\n2) Second\n(3) Third\n10. Tenth\na) Alpha\n(b) Beta")).toEqual([
      "First", "Second", "Third", "Tenth", "Alpha", "Beta",
    ]);
  });

  it("keeps meaningful leading text that only looks like a marker", () => {
    // No space after the symbol, or a capital letter abbreviation: not a list marker.
    expect(titles("-5% budget review\nA. Smith to call back\n2026 plan: share it")).toEqual([
      "-5% budget review", "A. Smith to call back", "2026 plan: share it",
    ]);
  });

  it("reads checkbox markers and never infers completion from a checked box", () => {
    const parsed = parseNextSteps("- [ ] Open item\n- [x] Done item\n[X] Bare checked\n* [ ] Starred");
    expect(parsed.map((s) => s.title)).toEqual(["Open item", "Done item", "Bare checked", "Starred"]);
    expect(parsed.map((s) => s.checkedInSource)).toEqual([false, true, true, false]);
    // A suggestion has no completion state at all.
    for (const s of parsed) expect(Object.keys(s)).not.toContain("is_completed");
  });

  it("joins indented continuation lines to the item above and keeps them in the description", () => {
    const [first, second] = parseNextSteps("- Prepare the pilot summary\n    include costs\n    and the timeline\n- Send it");
    expect(first).toMatchObject({ title: "Prepare the pilot summary", description: "include costs\nand the timeline" });
    expect(first.source).toBe("Prepare the pilot summary\ninclude costs\nand the timeline");
    expect(second.title).toBe("Send it");
  });

  it("does not attach an indented line after a blank line", () => {
    expect(titles("- First\n\n   Separate thought")).toEqual(["First", "Separate thought"]);
  });

  it("treats indented list items as their own suggestions", () => {
    expect(titles("- Parent\n  - Child step\n  - Other child")).toEqual(["Parent", "Child step", "Other child"]);
  });

  it("handles Windows and old Mac line endings", () => {
    expect(titles("- One\r\n- Two\r\n    more\r\n- Three\rFour")).toEqual(["One", "Two", "Three", "Four"]);
    expect(parseNextSteps("- Two\r\n    more")[0].description).toBe("more");
  });

  it("offers each line of unstructured text", () => {
    expect(titles("Email Lena about the workshop\nCheck the venue\n\nThink about pricing.")).toEqual([
      "Email Lena about the workshop", "Check the venue", "Think about pricing.",
    ]);
  });

  it("keeps a heading as a flagged suggestion instead of dropping it", () => {
    const parsed = parseNextSteps("Next steps:\n- Email Lena\n- Call Omar");
    expect(parsed.map((s) => [s.title, s.looksLikeHeading])).toEqual([
      ["Next steps:", true], ["Email Lena", false], ["Call Omar", false],
    ]);
    // A colon line not directly followed by a list item is an ordinary suggestion.
    expect(parseNextSteps("Remember:\n\n- Email Lena")[0].looksLikeHeading).toBe(false);
  });

  it("merges genuinely identical items (marker and spacing ignored) and counts them", () => {
    const parsed = parseNextSteps("- Email  Priya\n* Email Priya\n1. Email Priya");
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ title: "Email  Priya", occurrences: 3 });
  });

  it("does not merge items that differ only in case, accents or punctuation", () => {
    expect(titles("- Call René\n- Call Rene\n- call rené\n- Call René!\n- Call René?")).toEqual([
      "Call René", "Call Rene", "call rené", "Call René!", "Call René?",
    ]);
  });

  it("ignores lines that hold only a marker", () => {
    expect(titles("- \n-\n1.\n- Real item")).toEqual(["Real item"]);
  });

  it("shortens a long first line, flags it and keeps the full text in the description", () => {
    const long = `Prepare ${"the extended quarterly partner report ".repeat(10)}for Mira`;
    const [s] = parseNextSteps(`- ${long}\n  with appendix`);
    expect(s.titleShortened).toBe(true);
    expect(s.title.length).toBeLessThanOrEqual(LIMITS.followUpTitle);
    expect(s.title.endsWith("…")).toBe(true);
    expect(s.description).toBe(`${long}\nwith appendix`);
    expect(long.startsWith(s.title.slice(0, -1))).toBe(true);
  });

  it("handles an unusually long single word without exceeding the title limit", () => {
    const word = "x".repeat(450);
    const [s] = parseNextSteps(word);
    expect(s.title).toHaveLength(LIMITS.followUpTitle);
    expect(s.title).toBe(`${"x".repeat(199)}…`);
    expect(s.description).toBe(word);
  });

  it("keeps a description longer than the follow-up limit unchanged (the form reports it)", () => {
    const huge = `Summarize ${"long notes ".repeat(1500)}`.trim();
    expect(huge.length).toBeGreaterThan(LIMITS.longText);
    const [s] = parseNextSteps(huge);
    expect(s.description).toBe(huge); // never truncated silently
    expect(s.description.length).toBeGreaterThan(LIMITS.longText);
  });

  it("loses no meaningful source text: every non-marker character appears in a suggestion", () => {
    const text = "Plan:\n- [x] Send “Q4 deck” to Aiko (urgent!)\n    cc: Bram\n2) Book room 4.12\nFree text line\n- Send “Q4 deck” to Aiko (urgent!)";
    const parsed = parseNextSteps(text);
    const all = parsed.map((s) => `${s.title}\n${s.description}\n${s.source}`).join("\n");
    for (const fragment of ["Plan:", "Send “Q4 deck” to Aiko (urgent!)", "cc: Bram", "Book room 4.12", "Free text line"]) {
      expect(all).toContain(fragment);
    }
  });

  it("handles source text at the 20,000-character limit", () => {
    const lines = Array.from({ length: 400 }, (_, i) => `- Step ${i + 1} ${"y".repeat(35)}`);
    const text = lines.join("\n").slice(0, LIMITS.noteText);
    const parsed = parseNextSteps(text);
    expect(parsed.length).toBeGreaterThan(300);
    expect(parsed[0].title).toBe(`Step 1 ${"y".repeat(35)}`);
  });
});

describe("shortenTitle", () => {
  it("leaves titles within the limit untouched (apart from trimming)", () => {
    expect(shortenTitle("  Short  ")).toBe("Short");
    expect(shortenTitle("a".repeat(200))).toBe("a".repeat(200));
  });

  it("cuts at a word boundary when one is close enough", () => {
    const text = `${"word ".repeat(60)}`.trim();
    const short = shortenTitle(text);
    expect(short.length).toBeLessThanOrEqual(200);
    expect(short).toMatch(/word…$/);
  });
});
