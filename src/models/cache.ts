// A disk cache in front of any model. The key is the model name plus the exact request, so a
// replay returns the very same reply. The cache folder is committed: anyone can re-run the
// published results without a key, and re-runs never spend quota.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Model, ModelRequest } from "../model.ts";

export class CachedModel implements Model {
  readonly name: string;
  readonly stats = { hits: 0, misses: 0 };
  #inner: Model;
  #dir: string;

  constructor(inner: Model, dir: string) {
    this.#inner = inner;
    this.#dir = dir;
    this.name = inner.name;
  }

  async complete(request: ModelRequest): Promise<string> {
    const key = createHash("sha256").update(JSON.stringify({ model: this.#inner.name, request })).digest("hex");
    const path = join(this.#dir, key.slice(0, 2), `${key}.json`);
    if (existsSync(path)) {
      this.stats.hits++;
      return (JSON.parse(readFileSync(path, "utf8")) as { reply: string }).reply;
    }
    const reply = await this.#inner.complete(request);
    this.stats.misses++;
    mkdirSync(join(this.#dir, key.slice(0, 2)), { recursive: true });
    writeFileSync(path, JSON.stringify({ model: this.#inner.name, request, reply }, null, 1) + "\n");
    return reply;
  }
}
