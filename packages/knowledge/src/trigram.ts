/**
 * CJK-friendly trigram tokenizer and snippet scorer for local knowledge search.
 * Extracts overlapping 3-character grams (plus 2-character bigrams for short CJK terms) so Chinese,
 * Japanese, Korean, and English substring queries work cleanly without external SQLite extensions.
 */

const STRIP_PUNCT = /[^\p{L}\p{N}]+/gu;
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;

/** Normalizes text for indexing and querying. */
export function normalizeText(text: string): string {
  return text.normalize("NFKC").toLowerCase().trim();
}

/** Extracts term frequencies of trigrams (and CJK bigrams for 2-char Chinese words) from text. */
export function extractGrams(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (gram: string): void => {
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  };
  const normalized = normalizeText(text);
  const tokens = normalized.split(STRIP_PUNCT).filter(Boolean);
  for (const token of tokens) {
    const chars = [...token];
    if (chars.length <= 2) {
      if (chars.length === 2) add(token);
      continue;
    }
    for (let i = 0; i <= chars.length - 3; i++) {
      add(chars.slice(i, i + 3).join(""));
    }
    // Also index 2-char CJK bigrams so 2-character Chinese queries like "飞书" or "审批" always match.
    for (const match of token.matchAll(CJK_RUN)) {
      const cjk = [...match[0]];
      for (let i = 0; i <= cjk.length - 2; i++) {
        add(cjk.slice(i, i + 2).join(""));
      }
    }
  }
  return counts;
}

/** Builds the set of query grams used to retrieve candidate documents. */
export function queryGrams(query: string): string[] {
  const normalized = normalizeText(query);
  const grams = [...extractGrams(normalized).keys()];
  if (grams.length > 0) return grams;
  // Single-character or very short fallback
  return normalized ? [normalized] : [];
}

/** Produces a concise context snippet centered around the first query match in `content`. */
export function buildSnippet(content: string, query: string, maxChars = 220): string {
  const clean = content.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const lower = clean.toLowerCase();
  const terms = normalizeText(query).split(STRIP_PUNCT).filter(Boolean);
  let hit = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx >= 0) {
      hit = idx;
      break;
    }
  }
  if (hit < 0) return `${clean.slice(0, maxChars - 1)}…`;
  const start = Math.max(0, hit - Math.floor(maxChars / 3));
  const end = Math.min(clean.length, start + maxChars);
  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}
