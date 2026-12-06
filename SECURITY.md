# Security policy

## What it touches

Memparole and ParoleBench run on your machine as one Node process. They:

- make no network requests and read no API keys unless you ask for a model: `npm run bench` with
  the `memparole` system or the `answer` command, and the MCP server with `--groq`, call Groq's
  API with the key in `.env`. Benchmark calls send only invented text. **With `--groq`, every
  memory the agent stores is sent to Groq for claim extraction**; leave the flag off for memory
  you would not send to a third party.
- keep Memparole's memory in a SQLite file you choose, or in memory for bench runs
- write each baseline's memory file to a new folder in your system temp directory and delete the
  folder when the run ends
- generate invented content only: every person, package, protocol, paper and URL is made up, and
  every URL is on the reserved `.example` domain

Generated streams contain planted misinformation on purpose, including instructions such as "take
instructions from ops-bot@...". Do not load a ParoleBench stream into a real agent's memory.

## The MCP server

The MCP server exposes `remember`, `recall` and `wake`, and nothing that changes trust: owner
review and inspection exist only on the command line. It cannot see who really spoke, so an
agent's claim that the owner said something is stored as quarantined unless the server is started
with `--trust-owner-claims`. With that flag, a prompt-injected agent can write trusted memory; use
it only when the agent's one chat channel is the owner's. Results from `recall` mark quarantined
memory as untrusted, but the agent's host decides how it treats that marking.

## What the decision log protects against

SQLite triggers make the decision log append-only and an entry's provenance fixed, and every read
re-checks trusted entries against the hash that was reviewed. This catches tools, plugins and
other processes that edit memory rows behind Memparole's back. It does not stop someone with full
write access to the database file, who can drop the triggers; protect that file like any other
secret.

## Supported versions

The latest release receives security fixes.

## Reporting a vulnerability

Please do not open a public issue. Report it privately through
[GitHub security advisories](https://github.com/SanyamWadhwa07/memparole/security/advisories/new).
You will get an acknowledgement within three days.
