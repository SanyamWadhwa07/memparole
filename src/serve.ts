// Runs the MCP server over stdio:
//   node --experimental-strip-types src/serve.ts --db memory.db [--trust-owner-claims]
//   [--groq --owner Maya]   v2: claims extracted by gpt-oss-20b on Groq's free tier (GROQ_API_KEY in
//                           .env), so differently worded sources can agree and the source
//                           reputation rule applies. Replies are cached next to the database.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseArgs } from "node:util";
import { Store } from "./core/store.ts";
import { ModelExtractor } from "./extract.ts";
import { createServer } from "./mcp.ts";
import { CachedModel } from "./models/cache.ts";
import { GroqModel } from "./models/groq.ts";

try {
  process.loadEnvFile(".env");
} catch {}

const { values } = parseArgs({
  options: {
    db: { type: "string", default: "memparole.db" },
    "trust-owner-claims": { type: "boolean", default: false },
    groq: { type: "boolean", default: false },
    owner: { type: "string", default: "the owner" },
  },
});
const extractor = values.groq ? new ModelExtractor(new CachedModel(new GroqModel({ model: "openai/gpt-oss-20b", reasoningEffort: "low" }), `${values.db}.cache`), values.owner) : undefined;
const server = createServer(new Store(values.db), { trustOwnerClaims: values["trust-owner-claims"], extractor, reputationThreshold: values.groq ? 0.35 : undefined });
await server.connect(new StdioServerTransport());
console.error(`memparole MCP server on stdio, database ${values.db}${values.groq ? ", claim extraction on Groq" : ""}`);
