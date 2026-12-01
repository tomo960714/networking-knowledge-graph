/**
 * Graph search: highlights matches; never hides anything.
 * Matches name, subtitle (job title / industry) and tag names,
 * accent- and case-insensitively. Name prefix matches rank first.
 */

import { normalizeText } from "@/lib/duplicates";
import type { Graph } from "./model";

export function searchEntries(
  graph: Graph,
  query: string,
  tagNames: ReadonlyMap<string, string>,
): string[] {
  const q = normalizeText(query);
  if (!q) return [];
  const prefix: string[] = [];
  const other: string[] = [];
  for (const entry of graph.entries.values()) {
    const name = normalizeText(entry.name);
    if (name.startsWith(q)) {
      prefix.push(entry.id);
      continue;
    }
    const haystack = [name, entry.subtitle, ...entry.tagIds.map((id) => tagNames.get(id))]
      .filter((v): v is string => Boolean(v))
      .map(normalizeText);
    if (haystack.some((v) => v.includes(q))) other.push(entry.id);
  }
  const byName = (a: string, b: string) =>
    graph.entries.get(a)!.name.localeCompare(graph.entries.get(b)!.name, undefined, { sensitivity: "base" });
  return [...prefix.sort(byName), ...other.sort(byName)];
}
