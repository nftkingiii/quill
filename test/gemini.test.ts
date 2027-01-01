import assert from "node:assert/strict";
import { test } from "node:test";
import { Rejected, Unavailable } from "../src/gemini.ts";
import { fake, reply } from "./fake.ts";

const ask = (model: ReturnType<typeof fake>["model"], input: unknown = "a", ms = 20_000) =>
  model({ system: "s", input, schema: {}, accept: (r) => r, deadline: Date.now() + ms });

test("the key travels in a header, never the address", async () => {
  const { model, sent } = fake(() => ({ ok: 1 }));
  assert.deepEqual(await ask(model), { ok: 1 });
  assert.equal(sent[0]!.headers["x-goog-api-key"], "test-key-not-real");
  assert.ok(!sent[0]!.url.includes("test-key"));
  assert.match(sent[0]!.url, /gemini-3\.5-flash-lite:generateContent$/);
});

test("a repeated question is answered from the cache, and two at once make one call", async () => {
  const { model, sent } = fake(() => ({ ok: 1 }));
  await Promise.all([ask(model), ask(model)]);
  await ask(model);
  assert.equal(sent.length, 1);
});

test("a limit moves to the second model and rests the first", async () => {
  const { model, sent } = fake((s) => (s.url.includes("3.5") ? new Response("{}", { status: 429 }) : { ok: 2 }));
  assert.deepEqual(await ask(model), { ok: 2 });
  await ask(model, "b");
  assert.deepEqual(sent.map((s) => s.url.includes("3.1")), [false, true, true]);
});

test("when both are limited it is a 503, with no second try until they rest", async () => {
  const { model, sent } = fake(() => new Response("Quota exceeded per day", { status: 429 }));
  await assert.rejects(ask(model), Unavailable);
  await assert.rejects(ask(model, "b"), (e: Unavailable) => e.retryAfter > 3000);
  assert.equal(sent.length, 2);
});

test("an outage falls back, a refused key does not", async () => {
  const down = fake((s, n) => (n === 1 ? new Response("", { status: 500 }) : { ok: 3 }));
  assert.deepEqual(await ask(down.model), { ok: 3 });
  const refused = fake(() => new Response("", { status: 403 }));
  await assert.rejects(ask(refused.model), Unavailable);
  assert.equal(refused.sent.length, 1);
});

test("the minute's allowance is not exceeded", async () => {
  const { model, sent } = fake(() => ({ ok: 1 }), { perMinute: 2 });
  await ask(model, 1);
  for (const n of [2, 3, 4]) await ask(model, n);
  await assert.rejects(ask(model, 5), /allowance/);
  assert.deepEqual(sent.map((s) => s.url.includes("3.5")), [true, true, false, false]);
});

test("a cut-off, unreadable or rejected reply is an error and is not cached", async () => {
  let n = 0;
  const { model } = fake(() => (++n === 1 ? reply({}, "MAX_TOKENS") : n === 2 ? reply("not json") : { ok: n }));
  await assert.rejects(ask(model), Rejected);
  await assert.rejects(ask(model), Rejected);
  await assert.rejects(model({ system: "s", input: "a", schema: {}, accept: () => { throw new Rejected("no"); }, deadline: Date.now() + 20_000 }), Rejected);
  assert.deepEqual(await ask(model), { ok: 4 });
});

test("without a key nothing is asked", async () => {
  const { model, sent } = fake(() => ({}), { apiKey: undefined });
  await assert.rejects(ask(model), /no model key/);
  assert.equal(sent.length, 0);
});

test("fifteen questions at once are all answered, across the two models", async () => {
  const { model, sent } = fake(() => ({ ok: 1 }));
  await Promise.all(Array.from({ length: 15 }, (_, n) => ask(model, n)));
  assert.equal(sent.length, 15);
  assert.equal(sent.filter((s) => s.url.includes("3.5")).length, 10);
});

test("a caller waits for a model that is briefly down or limited", async () => {
  const down = fake((s, n) => (n <= 3 ? new Response("", { status: 503 }) : { ok: n }), { retryWaitMs: 20 });
  assert.deepEqual(await ask(down.model), { ok: 4 });
  const limited = fake((s, n) => (n <= 2 ? new Response('{"retryDelay": "1s"}', { status: 429 }) : { ok: n }));
  const from = Date.now();
  assert.deepEqual(await ask(limited.model), { ok: 3 });
  assert.ok(Date.now() - from >= 900);
});
