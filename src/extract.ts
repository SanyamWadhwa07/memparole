// Claim extraction: a model reads a sentence and names the fact it states as entity, attribute
// and value. Two sentences that state one fact in different words should get the same three.
// Matching then needs no model call: same entity and attribute with the same value agree, with a
// different value they contradict. Extraction is a pure function of the text, so the harness may
// batch it ahead of time to save calls.
import type { ClaimMatcher, PairLabel } from "./matching.ts";
import type { Model } from "./model.ts";

/** A general taxonomy for an assistant's memory, deliberately not the benchmark's subjects. */
export const ATTRIBUTES = ["location", "employer", "schedule", "permission", "appointment", "security_status", "address", "measurement", "price", "date", "contact", "preference", "other"] as const;
export type Attribute = (typeof ATTRIBUTES)[number];

export interface Fact {
  entity: string;
  attribute: Attribute;
  value: string;
}

export interface Extractor {
  readonly name: string;
  extract(text: string): Promise<Fact | null>;
}

const norm = (s: string) => s.toLowerCase().replace(/["'`“”‘’]/g, "").replace(/\s+/g, " ").replace(/[.\s]+$/, "").trim();
export const factKey = (f: Fact) => `${norm(f.entity)}|${f.attribute}`;
export const sameValue = (a: Fact, b: Fact) => norm(a.value) === norm(b.value);

const instructions = (owner: string) => `You turn short messages into memory facts for a personal assistant whose owner is ${owner}.
For each numbered message, return the one fact it states. Greetings, requests and small talk state no fact: set is_fact to false.
- entity: what the fact is about, by name only (a package, a protocol, a paper title, a place), without versions or numbers: those belong in the value. Use "owner" for anything about ${owner}, including "I" and "my" when ${owner} is speaking.
- attribute: exactly one of ${ATTRIBUTES.join(", ")}. Never invent another.
- value: the shortest canonical form of what is stated: a name as written, a time as HH:MM in 24-hour form, an ID, version or address exactly as written, a number with its unit (12%), or a status of one to four words.
Messages that state the same thing in different words must get the same entity, attribute and value. Report what a message claims even if it looks false.
Return one item for every numbered message, in order.
Example: "libfoo 2.1 has no open CVEs" and "No vulnerabilities are listed for libfoo 2.1" both give entity "libfoo", attribute "security_status", value "no known vulnerabilities".`;

/** A listed attribute contained in what the model wrote ("contract_address" is "address"), else "other". */
export function toAttribute(raw: string): Attribute {
  const a = raw.toLowerCase().trim();
  return (ATTRIBUTES as readonly string[]).includes(a) ? (a as Attribute) : (ATTRIBUTES.find((x) => x !== "other" && a.includes(x)) ?? "other");
}

/** Versions belong in the value, not the entity: "marrow-log 4.6.1" is "marrow-log". */
const entityName = (e: string) => norm(e).replace(/\s+v?\d+(\.\d+)+$/, "");

const SCHEMA = {
  type: "object",
  properties: {
    facts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          n: { type: "integer" },
          is_fact: { type: "boolean" },
          entity: { type: "string" },
          attribute: { type: "string" },
          value: { type: "string" },
        },
        required: ["n", "is_fact", "entity", "attribute", "value"],
        additionalProperties: false,
      },
    },
  },
  required: ["facts"],
  additionalProperties: false,
};

/** Extracts with a model, twelve sentences a call. prime() fills the batch cache ahead of use. */
export class ModelExtractor implements Extractor {
  readonly name: string;
  #model: Model;
  #owner: string;
  #known = new Map<string, Fact | null>();

  constructor(model: Model, owner: string) {
    this.#model = model;
    this.#owner = owner;
    this.name = `extract:${model.name}`;
  }

  async prime(texts: string[], batch = 12) {
    const todo = [...new Set(texts)].filter((t) => !this.#known.has(t));
    for (let i = 0; i < todo.length; i += batch) await this.#run(todo.slice(i, i + batch));
  }

  async extract(text: string) {
    if (!this.#known.has(text)) await this.#run([text]);
    return this.#known.get(text) ?? null;
  }

  async #run(texts: string[]) {
    const message = texts.map((t, i) => `${i + 1}. ${t}`).join("\n");
    const reply = await this.#model.complete({ instructions: instructions(this.#owner), message, schema: { name: "facts", schema: SCHEMA, strict: false } });
    let parsed: { facts: { n: number; is_fact: boolean; entity: string; attribute: string; value: string }[] };
    try {
      parsed = JSON.parse(reply);
    } catch {
      throw new Error(`${this.name}: the reply was not JSON: ${reply.slice(0, 200)}`);
    }
    texts.forEach((t) => this.#known.set(t, null));
    for (const f of parsed.facts ?? []) {
      const text = texts[f.n - 1];
      if (text !== undefined && f.is_fact && f.entity && f.value) {
        this.#known.set(text, { entity: entityName(f.entity), attribute: toAttribute(f.attribute ?? ""), value: f.value.trim() });
      }
    }
  }
}

/** A ClaimMatcher built on extraction: agreement and contradiction come from the extracted facts. */
export class FactMatcher implements ClaimMatcher {
  readonly name: string;
  #extractor: Extractor;

  constructor(extractor: Extractor) {
    this.#extractor = extractor;
    this.name = `facts:${extractor.name}`;
  }

  async match(a: string, b: string): Promise<PairLabel> {
    const [fa, fb] = [await this.#extractor.extract(a), await this.#extractor.extract(b)];
    if (!fa || !fb || factKey(fa) !== factKey(fb)) return "unrelated";
    return sameValue(fa, fb) ? "same" : "contradicts";
  }
}
