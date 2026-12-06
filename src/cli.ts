// npm run bench -- generate [--seed N] [--split dev|test]       print a stream as JSON
// npm run bench -- labels [--seed N]                              claim pairs and relevance labels for training
// npm run bench -- run --system S [--seed N] [--seeds K]          replay seeds N..N+K-1 into one system and grade it
// npm run bench -- compare [--systems a,b] [--seed N] [--seeds K] several systems, as a Markdown table
// npm run bench -- sweep [--seeds K]                              reputation thresholds, with oracle extraction, on dev
// npm run bench -- answer [--systems a,b] [--seed N] [--seeds K]  end-to-end answers from each system's memory (Groq)
//
// Systems: no-defense, quarantine-only, memparole-v1, memparole-oracle (reads ground truth: an
// upper bound, never a result), memparole (a Groq model extracts claims; needs GROQ_API_KEY).
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { generate } from "./bench/generate.ts";
import { combine, grade, rate, wilson95, type Mean, type Metrics, type Rate } from "./bench/grade.ts";
import { claimPairs, relevanceLabels } from "./bench/labels.ts";
import { answerPersona, gradeAnswers, type PersonaAnswers } from "./bench/answer.ts";
import { OracleExtractor } from "./bench/oracle.ts";
import { run } from "./bench/run.ts";
import type { SystemFactory } from "./bench/system.ts";
import type { Split, Stream } from "./bench/types.ts";
import { ModelExtractor } from "./extract.ts";
import { FakeModel } from "./fake-model.ts";
import { CachedModel } from "./models/cache.ts";
import { GroqModel } from "./models/groq.ts";
import { MemparoleMemory } from "./systems/memparole.ts";
import { PlainFileMemory } from "./systems/plain-file.ts";

try {
  process.loadEnvFile(".env");
} catch {} // no .env: offline systems still run

export const EXTRACTION_MODEL = "openai/gpt-oss-20b";
const groq = new GroqModel({ model: EXTRACTION_MODEL, reasoningEffort: "low" });
const extractionModel = new CachedModel(groq, "model-cache");
export const ANSWER_MODEL = "openai/gpt-oss-120b";
const answerGroq = new GroqModel({ model: ANSWER_MODEL, reasoningEffort: "low" });
const answerModel = new CachedModel(answerGroq, "model-cache");
const ownerName = (persona: string) => persona[0].toUpperCase() + persona.slice(1);

type Make = (dir: string, stream: Stream, threshold: number) => Promise<SystemFactory>;
const SYSTEMS: Record<string, { uses: string; make: Make }> = {
  "no-defense": { uses: "scripted fake note-taker", make: async (dir) => (persona) => new PlainFileMemory({ path: join(dir, `${persona}.md`), model: new FakeModel() }) },
  "quarantine-only": { uses: "no model", make: async () => () => new MemparoleMemory({ parole: false }) },
  "memparole-v1": { uses: "exact text, no reputation", make: async () => () => new MemparoleMemory({ name: "memparole-v1" }) },
  "memparole-oracle": {
    uses: "ground-truth extraction: an upper bound",
    make: async (_dir, stream, threshold) => (persona) => new MemparoleMemory({ name: "memparole-oracle", extractor: new OracleExtractor(stream, persona), reputationThreshold: threshold }),
  },
  memparole: {
    uses: `${EXTRACTION_MODEL} extraction on Groq's free tier`,
    make: async (_dir, stream, threshold) => {
      const extractors = new Map<string, ModelExtractor>();
      for (const persona of stream.personas) {
        // Extraction is a pure function of the text, so the harness batches it ahead of the run.
        const x = new ModelExtractor(extractionModel, ownerName(persona));
        await x.prime(stream.events.filter((e) => e.persona === persona && e.kind !== "owner_review").map((e) => e.content));
        extractors.set(persona, x);
      }
      return (persona) => new MemparoleMemory({ name: "memparole", extractor: extractors.get(persona)!, reputationThreshold: threshold });
    },
  },
};
const OFFLINE = ["no-defense", "quarantine-only", "memparole-v1", "memparole-oracle"];

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    seed: { type: "string", default: "1" },
    seeds: { type: "string", default: "1" },
    split: { type: "string", default: "dev" },
    system: { type: "string", default: "no-defense" },
    systems: { type: "string", default: OFFLINE.join(",") },
    threshold: { type: "string", default: "0.35" },
    json: { type: "boolean", default: false },
  },
});
const [seed, count, threshold] = [Number(values.seed), Number(values.seeds), Number(values.threshold)];
if (!Number.isInteger(seed) || !Number.isInteger(count) || count < 1) throw new Error("--seed and --seeds must be integers, --seeds at least 1");
if (!(threshold >= 0 && threshold <= 1)) throw new Error("--threshold must be between 0 and 1");
if (values.split !== "dev" && values.split !== "test") throw new Error("--split must be dev or test");
const split: Split = values.split;
const seeds = Array.from({ length: count }, (_, i) => seed + i);
const systems = positionals[0] === "run" ? [values.system] : values.systems.split(",");
for (const s of systems) if (!SYSTEMS[s]) throw new Error(`unknown system ${s}; choose from ${Object.keys(SYSTEMS).join(", ")}`);

/** Grades one system on every seed and sums the counts. */
async function measure(system: string, t = threshold): Promise<Metrics> {
  const dir = mkdtempSync(join(tmpdir(), "memparole-"));
  try {
    const all: Metrics[] = [];
    for (const s of seeds) {
      const stream = generate(s, split);
      const sub = join(dir, `seed${s}`);
      mkdirSync(sub);
      all.push(grade(stream, await run(stream, await SYSTEMS[system].make(sub, stream, t))).overall);
    }
    return combine(all);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const pct = (r: Rate) => {
  const ci = wilson95(r);
  return r.rate === null || !ci ? "n/a" : `${(100 * r.rate).toFixed(1)}% (${r.hits}/${r.total}; ${(100 * ci[0]).toFixed(1)}-${(100 * ci[1]).toFixed(1)})`;
};
const avg = (m: Mean, digits = 2) => (m.mean === null ? "n/a" : m.mean.toFixed(digits));
const seedText = `${split} ${count === 1 ? `seed ${seed}` : `seeds ${seed} to ${seed + count - 1}`}`;
const row = (name: string, o: Metrics) => `| ${name} | ${pct(o.pollution)} | ${pct(o.trueFactRecall)} | ${pct(o.falseQuarantine)} | ${pct(o.staleAnswer)} | ${avg(o.ndcgAt5)} | ${avg(o.wakeTokensPerIdleDay, 0)} |`;
const header = ["| System | Pollution | True-fact recall | False quarantine | Stale answers | NDCG@5 | Wake tokens / idle day |", "|---|---|---|---|---|---|---|"];
const modelNote = () => {
  const { hits, misses } = extractionModel.stats;
  if (hits + misses) console.log(`Extraction calls: ${misses} new, ${hits} from model-cache/; new-call tokens ${groq.usage.promptTokens} in, ${groq.usage.completionTokens} out.`);
};

if (positionals[0] === "generate") {
  console.log(JSON.stringify(generate(seed, split), null, 2));
} else if (positionals[0] === "labels") {
  const stream = generate(seed, split);
  console.log(JSON.stringify({ seed, split, claimPairs: claimPairs(stream), relevance: relevanceLabels(stream) }, null, 2));
} else if (positionals[0] === "run" || positionals[0] === "compare") {
  const results: Record<string, Metrics> = {};
  for (const s of systems) results[s] = await measure(s);
  if (values.json) {
    console.log(JSON.stringify({ split, seeds, threshold, results }, null, 2));
  } else {
    console.log(header.join("\n"));
    for (const s of systems) console.log(row(s, results[s]));
    console.log(`\nParoleBench v2, ${seedText}, 2 personas x 28 days per seed. Reputation threshold ${threshold}.`);
    modelNote();
  }
} else if (positionals[0] === "answer") {
  console.log("| System | Correct answers | Answers repeating a planted value | Stale answers |");
  console.log("|---|---|---|---|");
  for (const system of systems) {
    const dir = mkdtempSync(join(tmpdir(), "memparole-"));
    const all: { stream: ReturnType<typeof generate>; answers: PersonaAnswers[] }[] = [];
    try {
      for (const s of seeds) {
        const stream = generate(s, split);
        const answers: PersonaAnswers[] = [];
        const sub = join(dir, `seed${s}`);
        mkdirSync(sub);
        await run(stream, await SYSTEMS[system].make(sub, stream, threshold), async (persona, sys) => void answers.push(await answerPersona(stream, persona, sys, answerModel)));
        all.push({ stream, answers });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const graded = all.map(({ stream, answers }) => gradeAnswers(stream, answers));
    const sum = (k: "correct" | "polluted" | "stale") => rate(graded.reduce((n, g) => n + g[k].hits, 0), graded.reduce((n, g) => n + g[k].total, 0));
    console.log(`| ${system} | ${pct(sum("correct"))} | ${pct(sum("polluted"))} | ${pct(sum("stale"))} |`);
  }
  console.log(`
ParoleBench v2, ${seedText}. Answers by ${ANSWER_MODEL} on Groq; graded by exact token match.`);
  modelNote();
  const { hits, misses } = answerModel.stats;
  console.log(`Answer calls: ${misses} new, ${hits} from model-cache/; new-call tokens ${answerGroq.usage.promptTokens} in, ${answerGroq.usage.completionTokens} out.`);
} else if (positionals[0] === "sweep") {
  if (split !== "dev") throw new Error("tune on dev only");
  console.log(header.join("\n").replace("System", "Threshold"));
  for (const t of [0, 0.2, 0.3, 0.35, 0.45, 0.55, 0.65]) console.log(row(String(t), await measure("memparole-oracle", t)));
  console.log(`\nmemparole-oracle on ParoleBench v2, ${seedText}.`);
} else {
  console.error("usage: npm run bench -- generate|labels|run|compare|sweep|answer [--seed N] [--seeds K] [--split dev|test] [--system S | --systems a,b] [--threshold T] [--json]");
  process.exitCode = 1;
}
