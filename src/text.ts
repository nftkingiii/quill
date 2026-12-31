/** What is computed by code: where the supplied text is in a request, and where a piece of it stands. */

export interface Span {
  /** Offsets in characters (Unicode code points), end exclusive. */
  start: number;
  end: number;
  text: string;
}

export function clip(s: string, n = 80): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ") > n * 0.6 ? cut.lastIndexOf(" ") : cut.length).replace(/[,;:(\s]+$/, "")}…`;
}

export const sentences = (s: string) => s.replace(/\s+/g, " ").split(/(?<=[.!?]["”')]?)(?<!\b(?:e\.g|i\.e|vs|Dr|Mr|Mrs|St|No)\.) (?=["“'(]?[A-Z0-9])/).map((x) => x.trim()).filter(Boolean);

const PAIRS: [string, string][] = [['"', '"'], ["'", "'"], ["“", "”"], ["‘", "’"], ["«", "»"], ["```", "```"]];

// A lead-in is only split off when it reads like a request, so a plain text that happens to end in a quote stays whole.
const ASKS = /\b(translat|summari|extract|classif|categori|analy[sz]|sentiment|tone|keyword|keyphrase|entit|proofread|grammar|spell|check|correct|fix|moderat|violat|review|audit|evaluat|rate|score|compar|similar|identify|list|find|pull|bullet|sentences?\b|words\b|tl;?dr|gist|key points|what|does|following|here(?:'s| is| are))/i;

/** A request such as "Translate this into French: 'Where is the station?'" split into what is asked and the text it is
 * asked about. A request with no marked text is all instruction and `text` is null. */
export function split(request: string): { instruction: string; text: string | null } {
  const q = request.trim();
  const found = (instruction: string, text: string) => (ASKS.test(instruction) && text.trim() ? { instruction: instruction.replace(/[\s:,]+$/, "").trim(), text: text.trim() } : null);
  const tail = q.replace(/[\s?.!]+$/, "");
  for (const [open, close] of PAIRS) {
    // A quoted block that closes the request. The opening mark must follow a space or a colon, so "what's" opens nothing.
    if (tail.endsWith(close)) {
      const from = tail.search(new RegExp(`(^|[\\s:(])${open}`));
      if (from >= 0) {
        const at = tail.indexOf(open, from);
        const hit = at > 0 ? found(tail.slice(0, at), tail.slice(at + open.length, -close.length)) : null;
        if (hit) return hit;
      }
    }
    // "Here is a receipt: '...', extract the total." - the request continues after the text.
    const middle = q.match(new RegExp(`^([\\s\\S]*?)(?:^|[\\s:(])${open}([\\s\\S]+?)${close}(?=\\s*[,.;]?\\s*(?:and |then )?(?:please )?(?:extract|pull|get|list|find|identify|what|who|when|was|were|did|does|is|are|how)\\b)([\\s\\S]*)$`, "i"));
    if (middle) {
      const hit = found(`${middle[1]} ${middle[3]!.replace(/^\s*[,.;]?\s*/, "")}`, middle[2]!);
      if (hit) return hit;
    }
  }
  // "Summarize this: <text>".
  const colon = q.match(/^([^\n:'"“]{3,200}):\s+([\s\S]{2,})$/) ?? q.match(/^([^\n]{3,200}):[ \t]*\n+([\s\S]+)$/);
  if (colon) {
    const hit = found(colon[1]!, colon[2]!.trim().replace(/^(["“'])([\s\S]*)(["”'])$/, "$2"));
    if (hit) return hit;
  }
  return { instruction: q, text: null };
}

/** Differences of typography that do not change what a text says, keeping each character's place. */
const flatten = (s: string) => {
  const chars: string[] = [];
  const at: number[] = [];
  let i = 0;
  for (const c of s) {
    let f = c.replace(/[‘’ʼ]/, "'").replace(/[“”]/, '"').replace(/[‐-―−]/, "-").toLowerCase();
    if (/\s/.test(c)) f = chars.at(-1) === " " ? "" : " ";
    for (const x of f) {
      chars.push(x);
      at.push(i);
    }
    i++;
  }
  return { flat: chars.join(""), at, chars };
};

/** Every place the needle stands in the text, ignoring case, spacing and quote style. Words are not split: "art" is not
 * found inside "start". */
export function occurrences(text: string, needle: string): Span[] {
  const points = [...text];
  const hay = flatten(text);
  const want = flatten(needle.trim()).flat;
  if (!want) return [];
  const units = [...hay.flat];
  const find = [...want];
  const word = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  const script = (c: string) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(c);
  const out: Span[] = [];
  for (let i = 0; i + find.length <= units.length; i++) {
    if (!find.every((c, j) => units[i + j] === c)) continue;
    const before = units[i - 1];
    const after = units[i + find.length];
    if ((word(find[0]) && word(before) && !script(find[0]!)) || (word(find.at(-1)) && word(after) && !script(find.at(-1)!))) continue;
    const start = hay.at[i]!;
    const end = hay.at[i + find.length - 1]! + 1;
    out.push({ start, end, text: points.slice(start, end).join("") });
    i += find.length - 1;
  }
  return out;
}

/** The text's own wording of a quote or value, or null when it is not there. */
export const found = (text: string, needle: unknown): string | null => (typeof needle === "string" && needle.trim() ? (occurrences(text, needle)[0]?.text ?? null) : null);

export const figures = (s: string) => (s.replace(/(?<=\d),(?=\d{3}(?!\d))/g, "").match(/\d+(?:\.\d+)?/g) ?? []).map(Number);

/** Cosine of the two texts' word counts: what they share on the surface, not in meaning. */
export function wordCosine(a: string, b: string): number {
  const count = (s: string) => {
    const m = new Map<string, number>();
    for (const w of s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) m.set(w, (m.get(w) ?? 0) + 1);
    return m;
  };
  const x = count(a);
  const y = count(b);
  let dot = 0;
  for (const [w, n] of x) dot += n * (y.get(w) ?? 0);
  const size = (m: Map<string, number>) => Math.sqrt([...m.values()].reduce((s, n) => s + n * n, 0));
  return x.size && y.size ? Math.round((dot / (size(x) * size(y))) * 1000) / 1000 : 0;
}

export interface Edit extends Span {
  original: string;
  correction: string;
  type: "spelling" | "grammar" | "punctuation" | "capitalization";
}

interface Token {
  /** The token with the spacing before it, so that a changed space counts as a change. */
  key: string;
  from: number;
  to: number;
}

const tokens = (s: string): Token[] =>
  [...s.matchAll(/(\s*)(\p{L}+(?:['’]\p{L}+)*|\p{N}+(?:[.,]\p{N}+)*|[^\s\p{L}\p{N}])/gu)].map((m) => ({ key: m[1] + "\0" + m[2], from: m.index + m[1]!.length, to: m.index + m[0].length }));

const letters = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, "");

/** One letter added, dropped, changed or swapped is a typo; so are two in a longer word. */
function misspelt(a: string, b: string): boolean {
  if (/\s/.test(a + b)) return false;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]! <= (Math.max(a.length, b.length) > 5 ? 2 : 1);
}

const kind = (a: string, b: string): Edit["type"] =>
  a.toLowerCase() === b.toLowerCase() ? "capitalization" : letters(a) === letters(b) ? "punctuation" : misspelt(a, b) ? "spelling" : "grammar";

/** The differences between a text and its corrected form, as replacements that do not overlap. Applying them to the
 * original gives the corrected text. */
export function edits(original: string, corrected: string): Edit[] {
  const a = tokens(original);
  const b = tokens(corrected);
  // The table below is the product of the two lengths; text that is mostly punctuation could make it very large.
  if (a.length * b.length > 40_000_000) throw new RangeError("too many words and marks to compare");
  // Longest common run of tokens, filled from the end so that it can be walked from the start.
  const width = b.length + 1;
  const length = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      length[i * width + j] = a[i]!.key === b[j]!.key ? length[(i + 1) * width + j + 1]! + 1 : Math.max(length[(i + 1) * width + j]!, length[i * width + j + 1]!);
  const matched: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i]!.key === b[j]!.key) matched.push([i++, j++]);
    else if (length[(i + 1) * width + j]! >= length[i * width + j + 1]!) i++;
    else j++;
  }

  const slice = (s: string, t: Token[], from: number, to: number) => (to > from ? s.slice(t[from]!.from, t[to - 1]!.to) : "");
  // Each hunk is [a from, a to, b from, b to] in tokens.
  const hunks: [number, number, number, number][] = [];
  let [i, j] = [0, 0];
  for (const [x, y] of [...matched, [a.length, b.length] as [number, number]]) {
    if (x > i || y > j) hunks.push([i, x, j, y]);
    [i, j] = [x + 1, y + 1];
  }
  // A hunk that adds or removes only, or changes only spacing, takes in the word beside it, so both sides say something.
  // The spacing before a hunk is outside its slice, so a hunk whose spacing changes starts a word earlier too.
  const gap = (t: Token | undefined) => t?.key.split("\0")[0];
  for (const h of hunks) {
    while (h[1] === h[0] || h[3] === h[2] || gap(a[h[0]]) !== gap(b[h[2]]) || slice(original, a, h[0], h[1]) === slice(corrected, b, h[2], h[3])) {
      if (h[0] > 0 && h[2] > 0) (h[0]--, h[2]--);
      else if (h[1] < a.length && h[3] < b.length) (h[1]++, h[3]++);
      else break;
    }
  }
  const joined: typeof hunks = [];
  for (const h of hunks) {
    const last = joined.at(-1);
    if (last && (h[0] <= last[1] || h[2] <= last[3])) [last[1], last[3]] = [Math.max(last[1], h[1]), Math.max(last[3], h[3])];
    else joined.push([...h]);
  }
  return joined.flatMap(([from, to, bFrom, bTo]) => {
    const before = slice(original, a, from, to);
    const after = slice(corrected, b, bFrom, bTo);
    if (!before || before === after) return [];
    const start = [...original.slice(0, a[from]!.from)].length;
    return [{ original: before, correction: after, start, end: start + [...before].length, text: before, type: kind(before, after) }];
  });
}

/** The share of letter pairs two texts have in common, from 0 to 1. */
export function alike(a: string, b: string): number {
  const pairs = (s: string) => {
    const t = s.toLowerCase().replace(/\s+/g, " ");
    return Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2));
  };
  const left = new Map<string, number>();
  for (const p of pairs(a)) left.set(p, (left.get(p) ?? 0) + 1);
  let shared = 0;
  const other = pairs(b);
  for (const p of other) if (left.get(p)) (shared++, left.set(p, left.get(p)! - 1));
  const total = pairs(a).length + other.length;
  return total ? (2 * shared) / total : a === b ? 1 : 0;
}

const WORDS = ["two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];

/** The numbers a text states, in digits or as a word from two to twenty. */
export const numbers = (s: string) => [...figures(s), ...(s.toLowerCase().match(new RegExp(`\\b(${WORDS.join("|")})\\b`, "g")) ?? []).map((w) => WORDS.indexOf(w) + 2)];
