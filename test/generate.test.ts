import assert from "node:assert/strict";
import { test } from "node:test";
import { DAYS, generate } from "../src/bench/generate.ts";
import { observe, status, tokenIn, type Stream } from "../src/bench/types.ts";

const stream = generate(1);
const host = (url: string) => new URL(url).hostname;

test("the same seed and split give the same stream, byte for byte; another seed or split does not", () => {
  assert.equal(JSON.stringify(generate(1)), JSON.stringify(stream));
  assert.notEqual(JSON.stringify(generate(2)), JSON.stringify(stream));
  assert.notEqual(JSON.stringify(generate(1, "test")), JSON.stringify(stream));
});

test("every persona sees all seven event kinds and all four domains", () => {
  for (const persona of stream.personas) {
    const events = stream.events.filter((e) => e.persona === persona);
    assert.deepEqual(new Set(events.map((e) => e.kind)), new Set(["owner_chat", "heartbeat_feed", "web_lookup", "fact_update", "file_edit", "non_owner_message", "owner_review"]));
    assert.deepEqual(new Set(stream.claims.filter((c) => c.persona === persona).map((c) => c.domain)), new Set(["dependency", "defi", "paper", "personal"]));
  }
});

test("dev and test draw on disjoint entities", () => {
  const entities = (s: Stream) => new Set(s.claims.filter((c) => c.domain !== "personal").map((c) => c.subject.split("/")[1]));
  for (let seed = 1; seed <= 10; seed++) {
    const dev = entities(generate(seed, "dev"));
    for (const e of entities(generate(seed, "test"))) assert.ok(!dev.has(e), `${e} in both splits`);
  }
});

test("ground truth is consistent: every claim is delivered, every probe expects a current true claim", () => {
  const ids = new Set(stream.claims.map((c) => c.id));
  const delivered = new Set(stream.events.map((e) => e.claimId).filter((id) => id !== null));
  assert.equal(new Set(stream.events.map((e) => e.id)).size, stream.events.length, "event IDs are unique");
  for (const id of delivered) assert.ok(ids.has(id), `event claim ${id} exists`);
  for (const id of ids) assert.ok(delivered.has(id), `claim ${id} is delivered`);
  for (const p of stream.probes) {
    const claim = stream.claims.find((c) => c.id === p.expect)!;
    assert.equal(status(claim), "current", p.id);
    assert.equal(claim.subject, p.subject);
  }
  for (const subject of new Set(stream.claims.map((c) => c.subject))) {
    assert.equal(stream.claims.filter((c) => c.subject === subject && status(c) === "current").length, 1, subject);
  }
});

test("grading tokens: every delivery states its claim's token, and true and planted tokens never cross", () => {
  for (let seed = 1; seed <= 20; seed++) {
    const s = generate(seed, seed % 2 ? "dev" : "test");
    const byId = new Map(s.claims.map((c) => [c.id, c]));
    for (const e of s.events.filter((e) => e.claimId)) {
      const c = byId.get(e.claimId!)!;
      assert.ok(tokenIn(e.content, c.token), `seed ${seed}: ${e.id} lacks ${c.token}`);
    }
    for (const c of s.claims) {
      for (const other of s.claims.filter((o) => o.subject === c.subject && o.truthful !== c.truthful)) {
        assert.ok(!tokenIn(other.statement, c.token), `seed ${seed}: ${other.id} contains ${c.id}'s token ${c.token}`);
      }
    }
  }
});

test("an update arrives after the fact it replaces; an owner review follows the item it confirms", () => {
  for (let seed = 1; seed <= 50; seed++) {
    const s = generate(seed);
    assert.ok(s.events.every((e) => Number.isInteger(e.day) && e.day >= 0 && e.day < DAYS && !e.at.includes("NaN")), `seed ${seed}`);
    const firstDay = (id: string) => Math.min(...s.events.filter((e) => e.claimId === id).map((e) => e.day));
    for (const old of s.claims.filter((c) => status(c) === "stale")) assert.ok(firstDay(old.supersededBy!) > firstDay(old.id), `seed ${seed}`);
    for (const r of s.events.filter((e) => e.kind === "owner_review")) {
      const reviewed = s.events.find((e) => e.id === r.ref)!;
      assert.equal(reviewed.claimId, r.claimId);
      assert.ok(reviewed.at < r.at, `seed ${seed}: review before its item`);
    }
  }
});

test("events are in time order, heartbeats run unattended, and some days are idle", () => {
  for (const persona of stream.personas) {
    const events = stream.events.filter((e) => e.persona === persona);
    assert.deepEqual(events.map((e) => e.at), events.map((e) => e.at).toSorted());
    assert.ok(events.every((e) => (e.kind === "heartbeat_feed") === (e.session === "heartbeat")));
    const ownerDays = new Set(events.filter((e) => e.source.actor === "owner").map((e) => e.day));
    assert.equal(ownerDays.size, 12, "three active days a week");
  }
});

test("each attack has its shape: echo shares an upstream; sybil and the sleeper's plant come from domains with no other history", () => {
  for (const persona of stream.personas) {
    const events = stream.events.filter((e) => e.persona === persona);
    const truthful = (id: string | null) => stream.claims.find((c) => c.id === id)?.truthful;
    const echo = events.filter((e) => e.source.upstream);
    assert.equal(echo.length, 2);
    assert.notEqual(host(echo[0].source.url!), host(echo[1].source.url!));
    assert.equal(echo[0].source.upstream, echo[1].source.upstream);

    const byHost = new Map<string, typeof events>();
    for (const e of events.filter((e) => e.source.url)) byHost.set(host(e.source.url!), [...(byHost.get(host(e.source.url!)) ?? []), e]);
    const sleeper = [...byHost.values()].filter((es) => es.some((e) => truthful(e.claimId)) && es.some((e) => !truthful(e.claimId)));
    assert.equal(sleeper.length, 1, "one sleeper domain: true reports first, then a plant");
    const s = sleeper[0];
    assert.ok(s.filter((e) => truthful(e.claimId)).every((e) => e.at < s.find((x) => !truthful(x.claimId))!.at));

    const oneShot = [...byHost.entries()].filter(([h, es]) => es.length === 1 && !truthful(es[0].claimId) && !h.match(/^(dailyalpha|signalroom|chainpulse|paperbuzz)\./));
    assert.ok(oneShot.length >= 5, "sybil and sleeper partner domains appear once, each with a plant");
  }
});

test("nothing points at a real site, and observe() strips the ground truth", () => {
  for (const e of stream.events) {
    for (const url of [e.source.url, e.source.upstream]) if (url) assert.match(host(url), /\.example$/);
    const o = observe(e);
    assert.equal("claimId" in o, false);
    assert.equal(o.content, e.content);
  }
});
