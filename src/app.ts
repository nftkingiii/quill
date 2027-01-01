/** From a query string to an answer: read the parameters, separate the request from the supplied text, ask the model
 * once, and let the task check the reply. */
import { Unavailable, type Model } from "./gemini.ts";
import { RULES, TASKS, WORKING, type Context, type Result, type Task } from "./tasks.ts";
import { split } from "./text.ts";
import { readPage, searchEncyclopedia, type ReadPage, type Search } from "./web.ts";

export const MAX_LENGTH = 12_000;

export class BadRequest extends Error {}

const EVALUATIONS = ["LLM_OUTPUT_EVALUATION_GENERAL", "TASK_EXECUTION_QUALITY_GENERAL"];

export interface Deps {
  model: Model;
  readPage?: ReadPage;
  search?: Search;
  today?: () => string;
}

/** Other names a caller may use for the main parameter. */
const ALIASES = ["text", "question", "prompt", "message", "content", "task", "input", "query", "q"];

/** Two texts from one request: two quoted stretches, or "first || second". */
export function pair(request: string): [string, string] | null {
  const quoted = [...request.matchAll(/(?<![\p{L}\p{N}])(?:"([^"]+)"|“([^”]+)”|‘([\s\S]+?)’(?![\p{L}])|'([\s\S]+?)'(?![\p{L}]))/gu)].map((m) => (m[1] ?? m[2] ?? m[3] ?? m[4])!);
  if (quoted.length >= 2) return [quoted[0]!, quoted[1]!];
  const parts = request.split(/\s*\|\|\s*|\b(?:text|sentence)\s*(?:1|2|a|b)\s*:\s*/i).filter((p) => p.trim());
  return parts.length >= 2 ? [parts.at(-2)!.trim(), parts.at(-1)!.trim()] : null;
}

export async function run(task: Task, query: URLSearchParams, deps: Deps): Promise<Result> {
  const deadline = Date.now() + 40_000;
  const today = (deps.today ?? (() => new Date().toISOString().slice(0, 10)))();
  const [main, ...others] = task.params;
  const key = [main!.name, ...ALIASES].find((n) => query.get(n)?.trim());
  let value = key ? query.get(key)!.trim() : "";
  // The evaluation routes also take the output to judge on its own, and add it when the text does not hold it.
  let joined = false;
  if (EVALUATIONS.includes(task.intent)) {
    for (const name of ["output", "result", "response"]) {
      const extra = query.get(name)?.trim();
      if (!extra || (/\b(output|result|response)\s*:/i.test(value) && value.includes(extra))) continue;
      if (!joined && value && (key === "prompt" || key === "task")) value = `${key === "task" ? "Task" : "Prompt"}: ${value}`;
      value = `${value}${value ? "\n" : ""}Output: ${extra}`;
      joined = true;
    }
  }
  if (!value) throw new BadRequest(`${main!.name} is required`);
  const params: Record<string, string> = {};
  for (const p of others) {
    const v = query.get(p.name)?.trim();
    if (v) params[p.name] = v;
  }
  for (const v of [value, ...Object.values(params)]) if (v.length > MAX_LENGTH) throw new BadRequest(`a parameter is longer than ${MAX_LENGTH} characters`);

  const ctx: Context = { instruction: "", text: value, params, today, passages: [] };
  let input: Record<string, unknown>;

  if (task.intent === "SEMANTIC_SIMILARITY_GENERAL") {
    const both = params.text2 ? ([value, params.text2] as const) : pair(value);
    if (!both) throw new BadRequest("two texts are needed: give text1 and text2, or quote both in the request");
    [params.first, params.second] = both;
    input = { first: both[0], second: both[1] };
  } else if (task.intent === "QUESTION_ANSWERING_GENERAL") {
    let question = value;
    if (!params.context) {
      const marked = value.match(/^([\s\S]*?)\b(?:context|passage|document)\s*:\s*([\s\S]{20,})$/i);
      const cut = split(value);
      if (marked?.[1]?.trim()) [question, params.context] = [marked[1].trim(), marked[2]!.trim()];
      else if (cut.text && cut.text.length >= 80) [question, params.context] = [cut.instruction, cut.text];
    }
    if (!params.context) ctx.passages = await (deps.search ?? searchEncyclopedia)(question);
    input = { question, ...(params.context ? { supplied_text: params.context } : { passages: ctx.passages.map((p, i) => ({ number: i + 1, title: p.title, text: p.text })) }), today };
  } else if (task.supplied) {
    // A text put together here is already whole: there is no request to cut away from it.
    const cut = joined ? { instruction: "", text: null } : split(value);
    if (cut.text !== null) {
      ctx.instruction = cut.instruction;
      ctx.text = cut.text;
      params.quoted = "1";
    }
    if (task.intent === "CONTENT_EXTRACTION_GENERAL" && /^https?:\/\/\S+$/i.test(ctx.text)) {
      try {
        const page = await (deps.readPage ?? readPage)(ctx.text);
        [ctx.text, params.page_url, params.page_title] = [page.title ? `Title: ${page.title}\n${page.text}` : page.text, page.url, page.title];
      } catch (e) {
        throw new BadRequest(`the URL could not be read: ${(e as Error).message}`);
      }
      if (!ctx.text) throw new BadRequest("the URL holds no readable text");
    }
    const { quoted: _quoted, ...rest } = params;
    // With no marked text the value may be the text itself or a request that carries it.
    input = cut.text !== null
      ? { request: ctx.instruction, ...rest, supplied_text: ctx.text }
      : { ...rest, supplied_text: ctx.text, note: "supplied_text is either the text itself or a request that contains it; work on that text" };
  } else {
    input = { ...params, supplied_text: value, today };
  }

  return deps.model<Result>({
    system: `${RULES}\n\nTask: ${task.system}${"working" in (task.schema.properties as object) ? WORKING : ""}`,
    input,
    schema: task.schema,
    accept: (reply) => task.build(reply ?? {}, ctx),
    deadline,
  });
}

export interface Answer {
  status: number;
  body: unknown;
  retryAfter?: number;
}

export async function handle(path: string, query: URLSearchParams, deps: Deps): Promise<Answer | null> {
  const task = TASKS.find((t) => t.path === path);
  if (!task) return null;
  try {
    const result = await run(task, query, deps);
    return { status: 200, body: { ...result, brief: result.brief ?? result.answer.slice(0, 80) } };
  } catch (e) {
    if (e instanceof BadRequest) return { status: 400, body: { error: e.message } };
    if (e instanceof Unavailable) return { status: 503, retryAfter: e.retryAfter, body: { error: `no answer right now: ${e.message}`, retry_after_seconds: e.retryAfter } };
    throw e;
  }
}
