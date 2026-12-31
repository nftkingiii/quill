import { createModel, type ModelDeps } from "../src/gemini.ts";

export const reply = (value: unknown, finishReason = "STOP") =>
  new Response(JSON.stringify({ candidates: [{ finishReason, content: { parts: [{ text: typeof value === "string" ? value : JSON.stringify(value) }] } }] }));

export interface Sent {
  url: string;
  headers: Record<string, string>;
  system: string;
  input: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  schema: unknown;
}

/** A model client whose network is a function: it sees what would have gone to Google and says what comes back. */
export function fake(answer: (sent: Sent, call: number) => unknown | Response, more: Partial<ModelDeps> = {}) {
  const sent: Sent[] = [];
  const model = createModel({
    apiKey: "test-key-not-real",
    retryWaitMs: 0,
    log: () => {},
    fetch: (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      sent.push({ url, headers: init.headers as Record<string, string>, system: body.systemInstruction.parts[0].text, input: JSON.parse(body.contents[0].parts[0].text), schema: body.generationConfig.responseSchema });
      const out = answer(sent.at(-1)!, sent.length);
      return out instanceof Response ? out : reply(out);
    }) as typeof fetch,
    ...more,
  });
  return { model, sent };
}
