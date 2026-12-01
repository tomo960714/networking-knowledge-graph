/**
 * Lightweight, advisory duplicate detection for companies and people.
 * Exact comparison after normalization only — no fuzzy matching. Results are
 * warnings; nothing here ever blocks creating an entry.
 */

/** Lowercase, strip accents and punctuation, collapse whitespace. */
export function normalizeText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Legal-form suffixes ignored when comparing company names. */
const COMPANY_SUFFIXES = new Set([
  "inc", "incorporated", "ltd", "limited", "llc", "llp", "plc", "corp", "corporation",
  "co", "company", "gmbh", "ag", "sa", "sas", "srl", "spa", "bv", "nv", "oy", "ab", "as",
  "kft", "zrt", "nyrt", "bt", "group",
]);

export function normalizeCompanyName(name: string): string {
  const tokens = normalizeText(name).split(" ").filter(Boolean);
  while (tokens.length > 1 && COMPANY_SUFFIXES.has(tokens[tokens.length - 1])) tokens.pop();
  return tokens.join(" ");
}

/** Person names compare regardless of word order ("Doe John" = "John Doe"). */
export function normalizePersonName(name: string): string {
  return normalizeText(name).split(" ").filter(Boolean).sort().join(" ");
}

/** "https://www.Acme.com/about" → "acme.com"; null if not a URL. */
export function websiteKey(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const host = new URL(url.trim()).hostname.toLocaleLowerCase().replace(/^www\./, "");
    return host || null;
  } catch {
    return null;
  }
}

/** "https://de.linkedin.com/in/Ada-L/?x=1" → "ada-l"; null if not a profile URL. */
export function linkedInKey(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url.trim());
    if (!/(^|\.)linkedin\.com$/i.test(parsed.hostname)) return null;
    const match = parsed.pathname.match(/^\/in\/([^/]+)/i);
    return match ? decodeURIComponent(match[1]).toLocaleLowerCase() : null;
  } catch {
    return null;
  }
}

export type DuplicateMatch<T> = { entry: T; reasons: ("name" | "website" | "linkedin")[] };

type CompanyLike = { id: string; name: string; website: string | null };
type PersonLike = { id: string; name: string; linkedin_url: string | null };

export function findCompanyDuplicates<T extends CompanyLike>(
  existing: readonly T[],
  candidate: { id?: string; name?: string | null; website?: string | null },
): DuplicateMatch<T>[] {
  const name = candidate.name ? normalizeCompanyName(candidate.name) : "";
  const site = websiteKey(candidate.website);
  return collect(existing, candidate.id, (e) => {
    const reasons: DuplicateMatch<T>["reasons"] = [];
    if (name && normalizeCompanyName(e.name) === name) reasons.push("name");
    if (site && websiteKey(e.website) === site) reasons.push("website");
    return reasons;
  });
}

export function findPersonDuplicates<T extends PersonLike>(
  existing: readonly T[],
  candidate: { id?: string; name?: string | null; linkedin_url?: string | null },
): DuplicateMatch<T>[] {
  const name = candidate.name ? normalizePersonName(candidate.name) : "";
  const profile = linkedInKey(candidate.linkedin_url);
  return collect(existing, candidate.id, (e) => {
    const reasons: DuplicateMatch<T>["reasons"] = [];
    if (name && normalizePersonName(e.name) === name) reasons.push("name");
    if (profile && linkedInKey(e.linkedin_url) === profile) reasons.push("linkedin");
    return reasons;
  });
}

function collect<T extends { id: string }>(
  existing: readonly T[],
  selfId: string | undefined,
  reasonsFor: (entry: T) => DuplicateMatch<T>["reasons"],
): DuplicateMatch<T>[] {
  const matches: DuplicateMatch<T>[] = [];
  for (const entry of existing) {
    if (entry.id === selfId) continue;
    const reasons = reasonsFor(entry);
    if (reasons.length > 0) matches.push({ entry, reasons });
  }
  return matches;
}

export const REASON_LABEL: Record<DuplicateMatch<unknown>["reasons"][number], string> = {
  name: "same name",
  website: "same website",
  linkedin: "same LinkedIn profile",
};
