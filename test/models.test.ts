// The Groq client against a fake network, and the disk cache. No key, no network, no cost.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, mock, test } from "node:test";
import { FakeModel } from "../src/fake-model.ts";
import { CachedModel } from "../src/models/cache.ts";
import { GroqModel } from "../src/models/groq.ts";

const dir = await mkdtemp(join(tmpdir(), "memparole-models-"));
after(() => rm(dir, { recursive: true, force: true }));
afterEach(() => mock.restoreAll());

const reply = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 3 } }), { status: 200 });
const fakeFetch = (...responses: (() => Response)[]) => {
  const bodies: any[] = [];
  mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return responses[Math.min(bodies.length - 1, responses.length - 1)]();
  });
  return bodies;
};
const model = () => new GroqModel({ model: "openai/gpt-oss-20b", apiKey: "test-key", gapMs: 0, reasoningEffort: "low" });

test("sends the instruction, the message and the schema, at temperature 0, and counts tokens", async () => {
  const bodies = fakeFetch(() => reply('{"ok":true}'));
  const m = model();
  const text = await m.complete({ instructions: "be brief", message: "hi", schema: { name: "x", schema: { type: "object" } } });
  assert.equal(text, '{"ok":true}');
  assert.deepEqual(bodies[0].messages, [{ role: "system", content: "be brief" }, { role: "user", content: "hi" }]);
  assert.equal(bodies[0].temperature, 0);
  assert.equal(bodies[0].reasoning_effort, "low");
  assert.deepEqual(bodies[0].response_format, { type: "json_schema", json_schema: { name: "x", strict: true, schema: { type: "object" } } });
  assert.deepEqual(m.usage, { calls: 1, promptTokens: 10, completionTokens: 3 });
});

test("waits out a short 429 and retries; stops with a clear message at the daily cap", async () => {
  const bodies = fakeFetch(() => new Response("slow down", { status: 429, headers: { "retry-after": "0" } }), () => reply("done"));
  assert.equal(await model().complete({ instructions: "", message: "" }), "done");
  assert.equal(bodies.length, 2);

  mock.restoreAll();
  fakeFetch(() => new Response("daily", { status: 429, headers: { "retry-after": "3600" } }));
  await assert.rejects(model().complete({ instructions: "", message: "" }), /retry after 60 minutes \(the daily cap\)/);
});

test("a bad key or request fails at once, and a missing key says where to put it", async () => {
  fakeFetch(() => new Response('{"error":"invalid api key"}', { status: 401 }));
  await assert.rejects(model().complete({ instructions: "", message: "" }), /Groq 401 .*invalid api key/);
  await assert.rejects(new GroqModel({ model: "m", apiKey: "" }).complete({ instructions: "", message: "" }), /GROQ_API_KEY is not set/);
});

test("the cache replays the same request without calling the model, and keys on the request", async () => {
  const inner = new FakeModel(["first", "second"]);
  const cached = new CachedModel(inner, dir);
  assert.equal(await cached.complete({ instructions: "i", message: "a" }), "first");
  assert.equal(await cached.complete({ instructions: "i", message: "a" }), "first");
  assert.equal(await new CachedModel(new FakeModel([]), dir).complete({ instructions: "i", message: "a" }), "first", "survives a restart");
  assert.equal(await cached.complete({ instructions: "i", message: "b" }), "second");
  assert.deepEqual(cached.stats, { hits: 1, misses: 2 });
});
