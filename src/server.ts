import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { handle } from "./app.ts";
import { createModel } from "./gemini.ts";
import { createLimiter } from "./ratelimit.ts";
import { TASKS } from "./tasks.ts";

const model = createModel({
  apiKey: process.env.GEMINI_API_KEY?.trim(),
  models: process.env.GEMINI_MODELS?.split(",").map((m) => m.trim()).filter(Boolean),
  perMinute: Number(process.env.GEMINI_PER_MINUTE) || undefined,
});
const yaml = readFileSync(fileURLToPath(new URL("../miners/quill.yaml", import.meta.url)), "utf8");
const starter = readFileSync(fileURLToPath(new URL("../miners/quill-start.yaml", import.meta.url)), "utf8");
const allowed = createLimiter(60);
const about = {
  name: "Quill",
  note: "Text tasks answered by Google Gemini. On Google's free tier what you send may be used to improve its products and be read by human reviewers: send nothing confidential or personal.",
  endpoints: Object.fromEntries(TASKS.map((t) => [t.path, t.intent])),
};

// Documents arrive in the query string, so the header limit is raised to hold them.
createServer({ maxHeaderSize: 128 * 1024 }, async (req, res) => {
  const send = (status: number, body: unknown, headers: Record<string, string> = {}, type = "application/json") => {
    res.writeHead(status, { "content-type": `${type}; charset=utf-8`, "access-control-allow-origin": "*", ...headers });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };
  const started = Date.now();
  let path = "";
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    path = url.pathname;
    if (req.method !== "GET") return send(405, { error: "use GET" });
    if (path === "/health") return send(200, { ok: true, model_key: Boolean(process.env.GEMINI_API_KEY) });
    if (path === "/") return send(200, about);
    if (path === "/quill-start.yaml") return send(200, starter, {}, "text/yaml");
    if (path === "/quill.yaml") return send(200, yaml, {}, "text/yaml");
    // Railway sets the last x-forwarded-for entry itself; earlier ones are the caller's to invent.
    const ip = String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim() || req.socket.remoteAddress || "";
    if (!allowed(ip)) return send(429, { error: "too many requests" }, { "retry-after": "60" });
    const out = await handle(path, url.searchParams, { model });
    if (!out) return send(404, { error: "not found" });
    send(out.status, out.body, out.retryAfter ? { "retry-after": String(out.retryAfter) } : {});
    // No query text and no caller address: what people send stays out of the logs.
    console.log(`req ${JSON.stringify({ path, status: out.status, ms: Date.now() - started })}`);
  } catch (e) {
    console.error(`req ${JSON.stringify({ path, status: 500, error: (e as Error).message })}`);
    send(500, { error: "internal error" });
  }
}).listen(Number(process.env.PORT) || 8080, () => console.log("quill listening"));
