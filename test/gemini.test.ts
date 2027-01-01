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

/** Time that only moves when everyone is waiting for it. */
function stubbed() {
  let now = 1_000_000;
  const sleepers: { at: number; wake: () => void }[] = [];
  const settle = () => new Promise<void>((r) => setImmediate(r));
  return {
    now: () => now,
    sleep: (ms: number) => new Promise<void>((wake) => void sleepers.push({ at: now + ms, wake })),
    /** Moves to `at`, waking each sleeper on the way at its own time. */
    async to(at: number) {
      for (;;) {
        for (let i = 0; i < 20; i++) await settle();
        sleepers.sort((a, b) => a.at - b.at);
        if (!sleepers.length || sleepers[0]!.at > at) break;
        const next = sleepers.shift()!;
        now = Math.max(now, next.at);
        next.wake();
      }
      now = Math.max(now, at);
    },
  };
}

function timed(answer: Parameters<typeof fake>[0] = () => ({ ok: 1 }), more: Parameters<typeof fake>[1] = {}) {
  const time = stubbed();
  const from = time.now();
  const at: number[] = [];
  const client = fake((s, n) => (at.push(time.now() - from), answer(s, n)), { now: time.now, sleep: time.sleep, retryWaitMs: 2_000, ...more });
  const put = (input: unknown) =>
    client.model({ system: "s", input, schema: {}, accept: (r) => r, deadline: time.now() + 40_000 })
      .then(() => "ok", (e: Unavailable) => e.message);
  return { ...client, time, from, at, put };
}

test("thirty questions in a minute are all answered when slots come free within 20 seconds", async () => {
  const { put, time, from, at } = timed();
  const out = Array.from({ length: 20 }, (_, n) => put(n));
  await time.to(from + 45_000);
  out.push(...Array.from({ length: 10 }, (_, n) => put(20 + n)));
  await time.to(from + 70_000);
  assert.deepEqual(await Promise.all(out), Array(30).fill("ok"));
  assert.deepEqual(at.slice(20), Array(10).fill(60_000));
});

test("a queued question keeps its place ahead of later ones, and no minute holds more than the allowance", async () => {
  const { put, time, from, at, sent } = timed(undefined, { perMinute: 1 });
  const first = [put("a"), put("b")];
  await time.to(from + 45_000);
  const queued = [put("c"), put("d")];
  await time.to(from + 50_000);
  const late = put("e");
  await time.to(from + 130_000);
  assert.deepEqual(await Promise.all([...first, ...queued]), Array(4).fill("ok"));
  assert.match(await late, /allowance/);
  assert.deepEqual(sent.map((s) => s.input), ["a", "b", "c", "d"]);
  assert.deepEqual(at, [0, 0, 60_000, 60_000]);
});

test("a slot more than 20 seconds away is refused at once", async () => {
  const { put, sent } = timed();
  const out = await Promise.all(Array.from({ length: 30 }, (_, n) => put(n)));
  assert.equal(out.filter((o) => o === "ok").length, 20);
  assert.equal(sent.length, 20);
});

test("a short limit from Google is waited out, but never past 20 seconds in all", async () => {
  const wait = (s: string) => new Response(`{"retryDelay": "${s}"}`, { status: 429 });
  const short = timed((_, n) => (n <= 2 ? wait("5s") : { ok: n }));
  const one = short.put("a");
  await short.time.to(short.from + 30_000);
  assert.equal(await one, "ok");
  assert.deepEqual(short.at, [0, 0, 5_000]);
  const long = timed(() => wait("12s"));
  const two = long.put("a");
  await long.time.to(long.from + 30_000);
  assert.match(await two, /HTTP 429/);
  assert.deepEqual(long.at, [0, 0, 12_000, 12_000]);
});

const busy = () => new Response("", { status: 503 });

test("both models overloaded three times, then answering, still answers the question", async () => {
  const { put, time, from, at, sent } = timed((_, n) => (n <= 3 ? busy() : { ok: n }));
  const out = put("a");
  await time.to(from + 30_000);
  assert.equal(await out, "ok");
  assert.deepEqual(at, [0, 1_000, 3_000, 7_000]);
  assert.deepEqual(sent.map((s) => s.url.includes("3.5")), [true, false, true, false]);
});

test("an outage is retried on 5xx and network errors until the sixth call, then refused", async () => {
  const sixth = timed((_, n) => (n <= 5 ? busy() : { ok: n }));
  const one = sixth.put("a");
  await sixth.time.to(sixth.from + 30_000);
  assert.equal(await one, "ok");
  assert.deepEqual(sixth.at, [0, 1_000, 3_000, 7_000, 12_000, 17_000]);
  const never = timed(() => {
    throw new TypeError("fetch failed");
  });
  const two = never.put("a");
  await never.time.to(never.from + 30_000);
  assert.match(await two, /did not answer/);
  assert.equal(never.sent.length, 6);
});

test("a question that meets both models resting briefly waits instead of being refused", async () => {
  const { put, time, from, at } = timed((_, n) => (n <= 2 ? busy() : { ok: n }));
  const first = put("a");
  await time.to(from + 1_000);
  const second = put("b");
  await time.to(from + 30_000);
  assert.deepEqual(await Promise.all([first, second]), ["ok", "ok"]);
  assert.equal(at[2], 2_000);
});

test("a missing model is tried once more, and a refused request not at all", async () => {
  for (const [status, calls] of [[404, 2], [400, 1]] as const) {
    const { put, time, from, sent } = timed(() => new Response("", { status }));
    const out = put("a");
    await time.to(from + 30_000);
    assert.match(await out, new RegExp(`HTTP ${status}`));
    assert.equal(sent.length, calls);
  }
});

test("an answer is kept for an hour", async () => {
  const { put, time, from, sent } = timed();
  await put("a");
  await time.to(from + 3_599_000);
  await put("a");
  assert.equal(sent.length, 1);
  await time.to(from + 3_601_000);
  await put("a");
  assert.equal(sent.length, 2);
});
