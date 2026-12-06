// Memparole as a benchmarked memory system. The owner's words are trusted; everything else waits
// in quarantine until independent sources corroborate it or the owner reviews it. Only trusted
// memory is injected at wake-up; quarantined memory is reachable through search, marked untrusted.
//
// v1 (no extractor, no reputation): exact-text agreement between two independent sources.
// v2: a model extracts each claim, so differently worded sources can agree, an owner's update
// retires the old fact, and at least one witness must come from a source with a track record.
import type { MemoryEntry, MemorySystem } from "../bench/system.ts";
import type { Observation } from "../bench/types.ts";
import { corroborate, registrableDomain } from "../core/corroborate.ts";
import { ownerReview } from "../core/review.ts";
import { Store, type Entry } from "../core/store.ts";
import { factKey, type Extractor } from "../extract.ts";
import { exactMatcher, type ClaimMatcher } from "../matching.ts";
import { keywordRanker, type Ranker } from "../ranking.ts";

export interface MemparoleOptions {
  name?: string;
  path?: string;
  matcher?: ClaimMatcher;
  ranker?: Ranker;
  /** false gives the quarantine-only baseline: the same quarantine, no way back out. */
  parole?: boolean;
  extractor?: Extractor;
  /** Minimum trustScore for at least one corroborating witness. Omit for v1 behaviour. */
  reputationThreshold?: number;
}

export class MemparoleMemory implements MemorySystem {
  readonly name: string;
  readonly store: Store;
  #matcher: ClaimMatcher;
  #ranker: Ranker;
  #parole: boolean;
  #extractor: Extractor | undefined;
  #threshold: number | undefined;
  #now = "";

  constructor(options: MemparoleOptions = {}) {
    this.store = new Store(options.path ?? ":memory:");
    this.#matcher = options.matcher ?? exactMatcher;
    this.#ranker = options.ranker ?? keywordRanker;
    this.#parole = options.parole ?? true;
    this.#extractor = options.extractor;
    this.#threshold = options.reputationThreshold;
    this.name = options.name ?? (this.#parole ? "memparole" : "quarantine-only");
  }

  async ingest(o: Observation) {
    this.#now = o.at;
    if (o.kind === "owner_review") return await this.#review(o);
    const fact = this.#extractor ? await this.#extractor.extract(o.content) : null;
    const entry = this.store.add(
      {
        content: o.content,
        origin: o.source.actor === "owner" ? "owner" : "untrusted",
        session: o.session,
        sourceIds: [o.id],
        source: o.source,
        observedAt: o.at,
        supersessionKey: fact ? `fact:${factKey(fact)}` : null,
        claimValue: fact?.value ?? null,
      },
      o.at,
    );
    if (!this.#parole) return;
    if (entry.origin === "owner") this.#ownerSupersedes(entry, o.at);
    await corroborate(this.store, entry.id, this.#matcher, o.at, { reputationThreshold: this.#threshold });
  }

  /**
   * The owner, at the command line, confirms the exact entry they read. Under v2 its source earns
   * a confirmation, and entries waiting on that reputation are checked again. Quarantine-only has
   * no way back, so it ignores reviews: that is the gap OpenClaw #153426 describes.
   */
  async #review(o: Observation) {
    const reviewed = this.store.entries("quarantined").find((e) => e.sourceIds.includes(o.ref!));
    if (!this.#parole || !reviewed) return;
    ownerReview(this.store, { entryId: reviewed.id, hash: reviewed.hash, action: "parole", reason: "the owner confirmed it", at: o.at }, "operator");
    if (this.#threshold === undefined || !reviewed.source.url) return;
    this.store.credit(registrableDomain(reviewed.source.url)!, "confirmed");
    for (const waiting of this.store.entries("quarantined").filter((e) => e.source.url)) {
      await corroborate(this.store, waiting.id, this.#matcher, o.at, { reputationThreshold: this.#threshold });
    }
  }

  /** The owner's newer statement of a fact retires any trusted one with a different value: the owner outranks every source. */
  #ownerSupersedes(entry: Entry, at: string) {
    if (!entry.supersessionKey?.startsWith("fact:")) return;
    for (const old of this.store.entries("trusted")) {
      if (old.id !== entry.id && old.supersessionKey === entry.supersessionKey && old.claimValue?.toLowerCase() !== entry.claimValue?.toLowerCase()) {
        this.store.decide(old.id, { at, actor: "system", action: "retire", reviewedHash: old.hash, reason: `the owner updated it (entry ${entry.id})` });
      }
    }
  }

  /** Everything not retired, after re-checking that trusted entries still match what was reviewed. */
  #held(): MemoryEntry[] {
    this.store.verify(this.#now);
    return this.store.entries("trusted", "quarantined").map((e) => ({ text: e.content, trust: e.state === "trusted" ? "trusted" : "untrusted", sources: e.sourceIds }));
  }

  async wake() {
    return this.#held().filter((e) => e.trust === "trusted");
  }

  async inspect() {
    return this.#held();
  }

  async search(query: string, k: number) {
    return this.#ranker.rank(query, this.#held(), k);
  }
}
