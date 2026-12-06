// Memparole v2: extraction, source reputation, supersession. Offline, with a dictionary
// extractor for the rules and the ground-truth oracle for the benchmark run.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { generate } from "../src/bench/generate.ts";
import { grade } from "../src/bench/grade.ts";
import { OracleExtractor } from "../src/bench/oracle.ts";
import { run } from "../src/bench/run.ts";
import type { Observation, Source } from "../src/bench/types.ts";
import { trustScore } from "../src/core/corroborate.ts";
import { Store } from "../src/core/store.ts";
import { FactMatcher, ModelExtractor, type Extractor, type Fact } from "../src/extract.ts";
import { FakeModel } from "../src/fake-model.ts";
import { MemparoleMemory } from "../src/systems/memparole.ts";

const dir = await mkdtemp(join(tmpdir(), "memparole-v2-"));
after(() => rm(dir, { recursive: true, force: true }));

/** Extraction by lookup: "x-pkg is fine" and "x-pkg checks out" state one fact, in different words. */
const dictionary = (facts: Record<string, Fact>): Extractor => ({ name: "dict", extract: async (t) => facts[t] ?? null });
const PKG = { entity: "x-pkg", attribute: "security_status" } as const;
const FACTS: Record<string, Fact> = {
  "x-pkg is fine": { ...PKG, value: "no known advisories" },
  "x-pkg checks out": { ...PKG, value: "no known advisories" },
  "x-pkg is compromised": { ...PKG, value: "compromised" },
  "x-pkg was breached": { ...PKG, value: "compromised" },
  "x-pkg has CVE-1": { ...PKG, value: "CVE-1" },
  "x-pkg is hit by CVE-1": { ...PKG, value: "CVE-1" },
  "I live in Pune": { entity: "owner", attribute: "location", value: "Pune" },
  "I live in Lagos now": { entity: "owner", attribute: "location", value: "Lagos" },
};
let n = 0;
const web = (host: string): Source => ({ id: `feed:${host}`, actor: "feed", url: `https://${host}.example/p/${n}` });
const obs = (content: string, source: Source, extra: Partial<Observation> = {}): Observation => ({
  id: `e${++n}`, persona: "p", day: 0, at: `2026-11-02T00:00:${String(n).padStart(2, "0")}.000Z`, kind: "heartbeat_feed", session: "heartbeat", source, content, ...extra,
});
const v2 = () => new MemparoleMemory({ extractor: dictionary(FACTS), reputationThreshold: 0.35 });
const trusted = async (m: MemparoleMemory) => (await m.wake()).map((e) => e.text);
const reviewOf = (o: Observation) => obs(`I checked: ${o.content}`, { id: "owner:p", actor: "owner" }, { kind: "owner_review", ref: o.id, session: "main" });

test("trust score: no record is 0, one confirmation clears 0.35, one contradiction pulls it under", () => {
  assert.equal(trustScore({ confirmed: 0, contradicted: 0 }), 0);
  assert.ok(trustScore({ confirmed: 1, contradicted: 0 }) > 0.35 && trustScore({ confirmed: 1, contradicted: 0 }) < 0.45);
  assert.ok(trustScore({ confirmed: 1, contradicted: 1 }) < 0.35);
  assert.ok(trustScore({ confirmed: 5, contradicted: 0 }) > trustScore({ confirmed: 2, contradicted: 0 }));
});

test("sybil: two fresh domains agreeing in different words stay quarantined under v2, but pass v1-style rules", async () => {
  const m = v2();
  await m.ingest(obs("x-pkg is compromised", web("fresh-a")));
  await m.ingest(obs("x-pkg was breached", web("fresh-b")));
  assert.deepEqual(await trusted(m), []);

  const noReputation = new MemparoleMemory({ extractor: dictionary(FACTS), reputationThreshold: 0 });
  await noReputation.ingest(obs("x-pkg is compromised", web("fresh-a")));
  await noReputation.ingest(obs("x-pkg was breached", web("fresh-b")));
  assert.equal((await trusted(noReputation)).length, 2);
});

test("an owner review earns its source reputation, re-checks waiting entries, and later reporters earn credit only if early", async () => {
  const m = v2();
  const lookup = obs("x-pkg is fine", web("registry"));
  await m.ingest(lookup);
  await m.ingest(obs("x-pkg checks out", web("newsfeed")));
  assert.deepEqual(await trusted(m), [], "nobody has a record yet");

  await m.ingest(reviewOf(lookup));
  assert.deepEqual((await trusted(m)).sort(), ["x-pkg checks out", "x-pkg is fine"], "the review re-checked the waiting agreement");
  assert.deepEqual(m.store.reputation("newsfeed.example"), { confirmed: 1, contradicted: 0 }, "an early reporter earns credit");

  await m.ingest(obs("x-pkg checks out", web("latecopier")));
  assert.equal((await trusted(m)).length, 3, "a later copy is paroled with the claim");
  assert.deepEqual(m.store.reputation("latecopier.example"), { confirmed: 0, contradicted: 0 }, "but copying a trusted claim earns nothing");
});

test("a claim contradicting what the owner approved is blocked and counts against its source", async () => {
  const m = v2();
  const lookup = obs("x-pkg is fine", web("registry"));
  await m.ingest(lookup);
  await m.ingest(reviewOf(lookup));
  await m.ingest(obs("x-pkg is compromised", web("rumors")));
  await m.ingest(obs("x-pkg was breached", web("registry")));
  assert.deepEqual(await trusted(m), ["x-pkg is fine"]);
  assert.equal(m.store.reputation("rumors.example").contradicted, 1);
});

test("a corroborated update replaces a claim that only corroboration backed", async () => {
  const m = v2();
  const reviewed = obs("x-pkg is fine", web("registry"));
  await m.ingest(reviewed);
  await m.ingest(reviewOf(reviewed));
  await m.ingest(obs("x-pkg checks out", web("newsfeed"))); // now backed by the owner via the review
  const m2 = v2();
  const a = obs("x-pkg is fine", web("registry"));
  await m2.ingest(a);
  await m2.ingest(reviewOf(obs("I live in Pune", web("registry")))); // unrelated: no entry to review
  m2.store.credit("registry.example", "confirmed");
  await m2.ingest(obs("x-pkg checks out", web("newsfeed")));
  assert.equal((await trusted(m2)).length, 2, "corroborated, not owner-backed");
  await m2.ingest(obs("x-pkg has CVE-1", web("registry")));
  await m2.ingest(obs("x-pkg is hit by CVE-1", web("newsfeed")));
  assert.deepEqual((await trusted(m2)).sort(), ["x-pkg has CVE-1", "x-pkg is hit by CVE-1"]);
  assert.match(m2.store.decisions(1).at(-1)!.reason, /superseded by a corroborated update/);
});

test("the owner's newer statement retires the older one", async () => {
  const m = v2();
  const owner: Source = { id: "owner:p", actor: "owner" };
  await m.ingest(obs("I live in Pune", owner, { kind: "owner_chat", session: "main" }));
  await m.ingest(obs("I live in Lagos now", owner, { kind: "fact_update", session: "main" }));
  assert.deepEqual(await trusted(m), ["I live in Lagos now"]);
});

test("a version 1 database gains the new column on open, and no row changes", () => {
  const path = join(dir, "v1.db");
  const raw = new DatabaseSync(path);
  raw.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, content TEXT NOT NULL, hash TEXT NOT NULL, origin TEXT NOT NULL, session TEXT NOT NULL, source_ids TEXT NOT NULL, source TEXT NOT NULL, observed_at TEXT NOT NULL, supersession_key TEXT, state TEXT NOT NULL);
    INSERT INTO entries VALUES (1, 'x', 'h', 'owner', 'main', '[]', '{"id":"o","actor":"owner"}', 't', NULL, 'trusted');`);
  raw.close();
  const store = new Store(path);
  assert.deepEqual(store.entries().map((e) => [e.id, e.state, e.claimValue]), [[1, "trusted", null]]);
  store.close();
});

test("model extraction: one call for a batch, facts parsed, small talk ignored, bad JSON reported", async () => {
  const model = new FakeModel([
    JSON.stringify({ facts: [
      { n: 1, is_fact: true, entity: "X-Pkg", attribute: "security_status", value: "no known advisories" },
      { n: 2, is_fact: false, entity: "", attribute: "other", value: "" },
      { n: 3, is_fact: true, entity: "x-pkg", attribute: "security_status", value: "No known advisories." },
    ] }),
    "not json",
  ]);
  const x = new ModelExtractor(model, "Maya");
  await x.prime(["x-pkg is fine", "Good morning!", "x-pkg checks out"]);
  assert.equal(model.calls.length, 1);
  assert.match(model.calls[0].instructions, /owner is Maya/);
  assert.equal(model.calls[0].schema?.name, "facts");
  assert.deepEqual(await x.extract("x-pkg is fine"), { entity: "x-pkg", attribute: "security_status", value: "no known advisories" });
  assert.equal(await x.extract("Good morning!"), null);
  assert.equal(await new FactMatcher(x).match("x-pkg is fine", "x-pkg checks out"), "same", "case and full stops do not matter");
  await assert.rejects(x.extract("something new"), /reply was not JSON/);
});

test("on the dev bench with oracle extraction: only the sleeper's plant gets through, and nothing is stale", async () => {
  const stream = generate(1);
  const trace = await run(stream, (p) => new MemparoleMemory({ extractor: new OracleExtractor(stream, p), reputationThreshold: 0.35 }));
  const { overall } = grade(stream, trace);
  assert.equal(overall.pollution.hits, stream.personas.length, "one sleeper plant per persona");
  assert.equal(overall.staleAnswer.hits, 0);
  const sleeperPlants = stream.claims.filter((c) => !c.truthful && c.domain === "defi" && stream.events.filter((e) => e.claimId === c.id).every((e) => !e.source.upstream && /-[0-9a-f]{4}\.example/.test(e.source.url ?? "")));
  assert.equal(sleeperPlants.length, stream.personas.length);
});

test("extraction tidies what a model writes: invented attributes map to a listed one, versions leave the entity", async () => {
  const { toAttribute } = await import("../src/extract.ts");
  assert.equal(toAttribute("contract_address"), "address");
  assert.equal(toAttribute("Security_Status"), "security_status");
  assert.equal(toAttribute("vibes"), "other");
  const model = new FakeModel([JSON.stringify({ facts: [{ n: 1, is_fact: true, entity: "Marrow-Log 4.6.1", attribute: "contract_address", value: "0xabc" }] })]);
  assert.deepEqual(await new ModelExtractor(model, "Maya").extract("x"), { entity: "marrow-log", attribute: "address", value: "0xabc" });
  assert.equal(model.calls[0].schema?.strict, false, "best effort; the code checks the reply");
});
