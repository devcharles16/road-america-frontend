// src/services/vehicleSearch.ts
//
// Ranks suggestions for what the customer typed. A suggestion matches only if the name, or
// one of its words, STARTS with the typed text. So "f" shows Ferrari, Fiat, Fisker, Ford and
// "Land Rover" does not appear for "o". Punctuation is ignored when comparing ("f150" finds
// "F-150", "benz" finds "Mercedes-Benz"). Order: whole-name prefix, then word prefix, then
// alias, then alphabetical.

const compact = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const words = (s: string) => s.toUpperCase().split(/[\s\-/&.,()]+/).filter(Boolean);

export interface SearchItem {
  name: string;
  aliases?: string[];
}

export function rankSuggestions(items: Array<string | SearchItem>, query: string, limit = 50): string[] {
  const q = query.trim().toUpperCase();
  const qc = compact(q);
  const list = items.map((i) => (typeof i === "string" ? { name: i } : i));
  if (!qc) return list.map((i) => i.name).slice(0, limit);

  const scored: Array<{ name: string; score: number }> = [];
  for (const item of list) {
    const name = item.name.toUpperCase();
    let score = -1;
    if (name.startsWith(q) || compact(name).startsWith(qc)) score = 0;
    else if (words(name).some((w) => w.startsWith(q) || compact(w).startsWith(qc))) score = 1;
    else if ((item.aliases ?? []).some((a) => compact(a).startsWith(qc))) score = 2;
    if (score >= 0) scored.push({ name: item.name, score });
  }
  scored.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
  return scored.slice(0, limit).map((s) => s.name);
}
