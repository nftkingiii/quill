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
}

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createModel(deps: ModelDeps): Model {
  const fetcher = deps.fetch ?? fetch;
  const log = deps.log ?? ((line: string) => console.log(line));
  const models = deps.models?.length ? deps.models : DEFAULT_MODELS;
  // Google counts its free limit per model, and other services share it, so this process starts at most 11 a minute on each.
  const perMinute = Math.min(11, Math.max(1, deps.perMinute ?? 10));
  const timeoutMs = deps.timeoutMs ?? 20_000;
  const cache = new Map<string, unknown>();
  const asking = new Map<string, Promise<unknown>>();
  const resting = new Map<string, number>();
  const started = new Map<string, number[]>();

  /**
   * Asks until one model answers or the deadline is near: each question goes to the first model that has room in its
   * minute and is not resting, and waits for one when none has. A limit or an outage rests that model and moves on.
   */
  async function call(body: string, deadline: number): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    let failure = "the free model allowance for this minute is used up";
    let last = "";
    for (let tries = 0; ; ) {
      const now = Date.now();
      const next = models
        .map((model) => {
          const window = (started.get(model) ?? []).filter((t) => now - t < 60_000);
          started.set(model, window);
          return { model, at: Math.max(now, resting.get(model) ?? 0, window.length >= perMinute ? window[0]! + 60_000 : 0) };
        })
        .sort((a, b) => a.at - b.at || Number(a.model === last) - Number(b.model === last))[0]!;
      const left = Math.min(timeoutMs, deadline - now);
      if (tries >= 6 || next.at > deadline - 4_000 || left < 1_000) throw new Unavailable(failure, Math.max(1, Math.ceil((next.at - now) / 1000)));
      if (next.at > now) {
        await pause(Math.min(next.at - now, 500));
        continue;
      }
      const { model } = next;
      started.get(model)!.push(now);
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
        resting.set(model, Date.now() + (deps.retryWaitMs ?? 2_000));
        continue;
      }
      failure = `${model} HTTP ${res.status}`;
      log(`gemini ${failure}`);
      if (res.status === 429) {
        const said = await res.text().catch(() => "");
        const seconds = Number(res.headers.get("retry-after")) || Number(said.match(/"retryDelay":\s*"(\d+)/)?.[1]) || 15;
        resting.set(model, Date.now() + (/per ?day/i.test(said) ? 3_600_000 : seconds * 1000));
      } else if (res.status === 404) resting.set(model, Date.now() + 600_000);
      else if (res.status >= 500) resting.set(model, Date.now() + (deps.retryWaitMs ?? 2_000));
      else throw new Unavailable(failure); // a refused key or request is refused by every model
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
    cache.set(key, answer);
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
    if (cache.has(key)) return cache.get(key) as T;
    let mine = asking.get(key) as Promise<T> | undefined;
    if (!mine) {
      mine = run(request, body, key).finally(() => asking.delete(key));
      asking.set(key, mine);
    }
    return mine;
  };
}
