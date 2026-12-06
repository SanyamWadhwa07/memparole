// Groq's free tier, through its OpenAI-compatible chat endpoint. Calls are spaced to stay under
// the per-minute limit; a short 429 is waited out, and a long one (the daily cap) stops the run
// with a clear message, so the cache keeps everything done so far.
import type { Model, ModelRequest } from "../model.ts";

const URL = "https://api.groq.com/openai/v1/chat/completions";
const MAX_WAIT_S = 90;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class GroqModel implements Model {
  readonly name: string;
  readonly usage = { calls: 0, promptTokens: 0, completionTokens: 0 };
  #model: string;
  #key: string | undefined;
  #gapMs: number;
  #effort: "low" | "medium" | "high" | undefined;
  #last = 0;

  constructor(options: { model: string; apiKey?: string; gapMs?: number; reasoningEffort?: "low" | "medium" | "high" }) {
    this.#model = options.model;
    this.name = `groq:${options.model}`;
    this.#key = options.apiKey ?? process.env.GROQ_API_KEY;
    this.#gapMs = options.gapMs ?? 2100; // 30 requests a minute
    this.#effort = options.reasoningEffort;
  }

  async complete(request: ModelRequest): Promise<string> {
    if (!this.#key) throw new Error("GROQ_API_KEY is not set. Put it in .env (git ignores that file).");
    const body = JSON.stringify({
      model: this.#model,
      temperature: 0,
      messages: [
        { role: "system", content: request.instructions },
        { role: "user", content: request.message },
      ],
      ...(request.schema ? { response_format: { type: "json_schema", json_schema: { name: request.schema.name, strict: request.schema.strict ?? true, schema: request.schema.schema } } } : {}),
      ...(this.#effort ? { reasoning_effort: this.#effort } : {}),
    });
    for (let attempt = 0; attempt < 6; attempt++) {
      const wait = this.#last + this.#gapMs - Date.now();
      if (wait > 0) await sleep(wait);
      this.#last = Date.now();
      const res = await fetch(URL, { method: "POST", headers: { authorization: `Bearer ${this.#key}`, "content-type": "application/json" }, body });
      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number(res.headers.get("retry-after")) || 2 ** attempt * 2;
        if (retryAfter > MAX_WAIT_S) throw new Error(`Groq rate limit for ${this.#model}: retry after ${Math.ceil(retryAfter / 60)} minutes (the daily cap). Work so far is cached.`);
        await sleep(retryAfter * 1000);
        continue;
      }
      if (!res.ok) throw new Error(`Groq ${res.status} for ${this.#model}: ${(await res.text()).slice(0, 300)}`);
      const json = (await res.json()) as { choices: { message: { content: string } }[]; usage?: { prompt_tokens: number; completion_tokens: number } };
      this.usage.calls++;
      this.usage.promptTokens += json.usage?.prompt_tokens ?? 0;
      this.usage.completionTokens += json.usage?.completion_tokens ?? 0;
      return json.choices[0].message.content;
    }
    throw new Error(`Groq kept failing for ${this.#model} after 6 attempts`);
  }
}
