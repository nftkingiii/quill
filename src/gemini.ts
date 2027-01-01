/** The one model call a question gets: Google Gemini's free tier, a list of models, a per-minute allowance shared with
 * other services, a cache, and an honest failure when none of that yields a reply. The key goes in a header only. */
import { createHash } from "node:crypto";

export const DEFAULT_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
const BASE = "https://generativelanguage.googleapis.com/v1beta/models";

/** No answer can be given now; the caller says so with a 503. */
export class Unavailable extends Error {
  retryAfter: number;
  constructor(message: string, retryAfter = 30) {
    super(message);
    this.retryAfter = retryAfter;
  }
}
/** The model replied, but what it said failed a check made against the input. */
export class Rejected extends Unavailable {}

export interface ModelRequest<T> {
  system: string;
  input: unknown;
  schema: Record<string, unknown>;
  /** Turns a reply into the answer, or throws Rejected. Only accepted answers are cached. */
  accept: (reply: any) => T; // eslint-disable-line @typescript-eslint/no-explicit-any
  deadline: number;
}

export type Model = <T>(request: ModelRequest<T>) => Promise<T>;

export interface ModelDeps {
  apiKey?: string;
  models?: string[];
  perMinute?: number;
  timeoutMs?: number;
  retryWaitMs?: number;
  fetch?: typeof fetch;
  log?: (line: string) => void;
  /** The clock and the wait, so a test can run a minute in no time. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** The longest a question is held for a free slot, all its waits together. */
export const MAX_QUEUE_MS = 20_000;
const CACHE_MS = 3_600_000;
/** The waits after the first, second, ... outage a question meets. */
const BACKOFF_MS = [1_000, 2_000, 4_000, 5_000, 5_000];
const USED_UP = "the free model allowance for this minute is used up";

export function createModel(deps: ModelDeps): Model {
  const fetcher = deps.fetch ?? fetch;
  const log = deps.log ?? ((line: string) => console.log(line));
  const models = deps.models?.length ? deps.models : DEFAULT_MODELS;
  // Google counts its free limit per model, and other services share it, so this process starts at most 11 a minute on each.
  const perMinute = Math.min(11, Math.max(1, deps.perMinute ?? 10));
  const timeoutMs = deps.timeoutMs ?? 20_000;
  const clock = deps.now ?? Date.now;
  const pause = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const cache = new Map<string, { answer: unknown; until: number }>();
  const asking = new Map<string, Promise<unknown>>();
  const resting = new Map<string, number>();
  const started = new Map<string, number[]>();

  /**
   * Books the earliest free slot on any model that is not resting, if it comes within `patience`. A slot may lie in the
   * future; booking it is what queues the question, so those who came first are served first.
   */
  function book(patience: number, last: string): { model: string; at: number } | { wait: number } {
    const now = clock();
    const next = models
      .map((model) => {
        const window = (started.get(model) ?? []).filter((t) => now - t < 60_000);
        started.set(model, window);
        const free = window.length >= perMinute ? window[window.length - perMinute]! + 60_000 : 0;
        return { model, at: Math.max(now, resting.get(model) ?? 0, free) };
      })
      .sort((a, b) => a.at - b.at || Number(a.model === last) - Number(b.model === last))[0]!;
    if (next.at - now > patience) return { wait: next.at - now };
    const window = started.get(next.model)!;
    window.push(next.at);
    window.sort((a, b) => a - b);
    return next;
  }

  /**
   * Gets one reply in at most six calls and MAX_QUEUE_MS of waiting. A used-up minute is not a failure: the question tries
   * the other models, then waits for a slot. A model that is overloaded or unreachable rests briefly and the question
   * tries again, a little later each time. A missing model is tried once more; other 4xx errors are not tried again.
   */
  async function call(body: string, deadline: number): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    let failure = USED_UP;
    let last = "";
    let waited = 0;
    let missing = 0;
    let outages = 0;
    let tries = 0;
    const refuse = (why: string, wait?: number): never => {
      // No query text: only why, and how far off the next slot is.
      log(`gemini refused after ${tries} calls: ${why}${wait === undefined ? "" : `, next slot in ${Math.ceil(wait / 1000)}s`}`);
      throw new Unavailable(why, wait === undefined ? 30 : Math.max(1, Math.ceil(wait / 1000)));
    };
    const backOff = async () => {
      const ms = BACKOFF_MS[outages++]!;
      if (tries >= 6 || waited + ms > MAX_QUEUE_MS || clock() + ms > deadline - 4_000) refuse(failure);
      await pause(ms);
      waited += ms;
    };
    for (;;) {
      // A slot is no use unless it leaves the model a few seconds before the caller gives up.
      const slot = book(Math.min(MAX_QUEUE_MS - waited, deadline - clock() - 4_000), last);
      if (!("model" in slot)) return refuse(failure, slot.wait);
      const { model, at } = slot;
      const hold = at - clock();
      if (hold > 0) {
        await pause(hold);
        waited += hold;
        // The model hit a limit or went down while this question was queued for it: give the slot back and look again.
        if ((resting.get(model) ?? 0) > at) {
          const window = started.get(model)!;
          const mine = window.indexOf(at);
          if (mine >= 0) window.splice(mine, 1);
          continue;
        }
      }
      const left = Math.min(timeoutMs, deadline - clock());
      if (left < 1_000) refuse(failure);
      last = model;
      tries++;
      let res: Response;
      try {
        res = await fetcher(`${BASE}/${encodeURIComponent(model)}:generateContent`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": deps.apiKey! },
          body,
          signal: AbortSignal.timeout(left),
        });
        if (res.ok) {
          log(`gemini ${model} answered`);
          return await res.json();
        }
      } catch (e) {
        failure = `${model} ${(e as Error).name === "TimeoutError" ? "timed out" : "did not answer"}`;
        log(`gemini ${failure}`);
        resting.set(model, clock() + (deps.retryWaitMs ?? 2_000));
        await backOff();
        continue;
      }
      failure = `${model} HTTP ${res.status}`;
      log(`gemini ${failure}`);
      if (res.status === 429) {
        const said = await res.text().catch(() => "");
        const seconds = Number(res.headers.get("retry-after")) || Number(said.match(/"retryDelay":\s*"(\d+)/)?.[1]) || 15;
        resting.set(model, clock() + (/per ?day/i.test(said) ? 3_600_000 : seconds * 1000));
        if (tries >= 6) refuse(failure);
        continue;
      }
      if (res.status !== 404 && res.status < 500) throw new Unavailable(failure); // a refused key or request is refused by every model
      if (res.status === 404) {
        resting.set(model, clock() + 600_000);
        if (++missing > 1 || tries >= 6) refuse(failure);
      } else {
        resting.set(model, clock() + (deps.retryWaitMs ?? 2_000));
        await backOff();
      }
    }
  }

  async function run<T>(request: ModelRequest<T>, body: string, key: string): Promise<T> {
    const out = await call(body, request.deadline);
    const first = out?.candidates?.[0];
    if (first?.finishReason !== "STOP") throw new Rejected(`the model gave no complete reply (${first?.finishReason ?? out?.promptFeedback?.blockReason ?? "empty"})`);
    let reply: unknown;
    try {
      reply = JSON.parse((first.content?.parts ?? []).filter((p: any) => !p.thought).map((p: any) => p.text ?? "").join("")); // eslint-disable-line @typescript-eslint/no-explicit-any
    } catch {
      throw new Rejected("the model reply was not readable");
    }
    const answer = request.accept(reply);
    cache.delete(key);
    cache.set(key, { answer, until: clock() + CACHE_MS });
    if (cache.size > 500) cache.delete(cache.keys().next().value!);
    return answer;
  }

  return async function ask<T>(request: ModelRequest<T>): Promise<T> {
    if (!deps.apiKey) throw new Unavailable("no model key is configured on this server", 3600);
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: request.system }] },
      contents: [{ role: "user", parts: [{ text: JSON.stringify(request.input) }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 8192, responseMimeType: "application/json", responseSchema: request.schema },
    });
    const key = createHash("sha256").update(body).digest("hex");
    const kept = cache.get(key);
    if (kept && kept.until > clock()) return kept.answer as T;
    let mine = asking.get(key) as Promise<T> | undefined;
    if (!mine) {
      mine = run(request, body, key).finally(() => asking.delete(key));
      asking.set(key, mine);
    }
    return mine;
  };
}
