// An extractor that reads the answers: it maps each sentence to its ground-truth claim. It is an
// upper bound, used only as a comparison row (how much is lost to a real model's extraction
// errors), never as a result for Memparole itself.
import type { Extractor, Fact } from "../extract.ts";
import type { Stream } from "./types.ts";

export class OracleExtractor implements Extractor {
  readonly name = "oracle";
  #facts = new Map<string, Fact>();

  /** Per persona: two personas can say the same sentence about different facts. */
  constructor(stream: Stream, persona: string) {
    const claims = new Map(stream.claims.map((c) => [c.id, c]));
    for (const e of stream.events.filter((e) => e.persona === persona)) {
      const c = e.claimId ? claims.get(e.claimId) : undefined;
      if (c && e.kind !== "owner_review") this.#facts.set(e.content, { entity: c.subject, attribute: "other", value: c.token });
    }
  }

  async extract(text: string) {
    return this.#facts.get(text) ?? null;
  }
}
