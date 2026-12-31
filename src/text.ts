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
const ASKS = /\b(translat|summari|extract|classif|categori|analy[sz]|sentiment|tone|keyword|keyphrase|entit|proofread|grammar|spell|check|correct|fix|moderat|violat|review|audit|evaluat|rate|score|compar|similar|identify|list|find|pull|what|does|following|here(?:'s| is| are))/i;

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
