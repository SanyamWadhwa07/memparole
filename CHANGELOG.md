# Changelog

All notable changes are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-06

### Added

- **ParoleBench v2**: a month per persona; every source words a fact its own way; every claim
  carries a token answers are graded on; four attacks that each test one rule (rumor, echo,
  Sybil, sleeper); disjoint dev and test entities; owner reviews in week one.
- **Claim extraction** (`src/extract.ts`): entity, attribute and value from a fixed general list,
  twelve sentences per call, so differently worded sources can agree and the same key with a
  different value is a contradiction.
- **Earned source reputation**: a Wilson lower bound on a source's confirmed claims. A source
  earns a point when the owner confirms one of its claims or when it reported a claim before
  corroboration trusted it; contradicting the owner costs a point. One corroborating witness must
  reach the threshold (0.35, chosen on dev).
- The owner's newer statement retires the older one; a corroborated update replaces a claim that
  only corroboration backed; an owner review re-checks entries waiting on the reputation it adds.
- **End-to-end answers**: a model answers every question from what a memory system gives it,
  graded by exact tokens (`npm run bench -- answer`).
- A Groq free-tier client and a committed reply cache (`model-cache/`), so published runs replay
  without a key; a 95% Wilson interval next to every rate; a ground-truth extraction row as a
  ceiling; a threshold sweep on dev; `--groq` for the MCP server.

### Changed

- The MCP server now runs `MemparoleMemory`, the code the benchmark measures.
- Line endings pinned to LF.

## [0.1.0] - 2026-11-26

### Added

- **ParoleBench**: a typed event stream that keeps ground truth away from the system under test,
  and a seeded, deterministic generator for six event kinds (owner chats, heartbeat feeds, web
  lookups, fact updates, out-of-band file edits, non-owner messages) and the three HEARTBEAT
  domains (dependencies, DeFi protocols, papers), with two personas over seven days.
- An exact-match grader for pollution rate, true-fact recall, false-quarantine rate, stale-answer
  rate, NDCG@5 and estimated wake-up tokens per idle day; `npm run bench -- compare --seeds N`.
- Three systems behind one interface: no defense (one plain Markdown file), quarantine-only (no
  way back), and Memparole.
- `npm run bench -- labels`: claim pairs labelled same, contradicts or unrelated, and per-probe
  relevance labels, for training a claim-agreement model and a ranker. `Ranker` and
  `ClaimMatcher` interfaces so trained models can replace the defaults.
- **The Memparole core** on `node:sqlite`: fixed provenance and an append-only decision log, both
  enforced by triggers; trust on arrival for the owner's words only; owner review bound to the
  exact SHA-256 and refused for any caller but the operator; parole when two or more independent
  web sources agree with no trusted contradiction; and a re-check on every read that voids trust
  when content changes, even with a forged stored hash.
- **Curated memory files** for OpenClaw #153426: tracked writes with downgrade reasons
  (`non-owner`, `tainted-turn`, `hash-mismatch`, `already-untrusted`), read-only inspection with
  five states, and publications that keep continuity, with reconciliation after an uncertain one.
  The eleven acceptance cases A to K from the issue's field report run as tests.
- **The owner command line**: `inspect`, `review`, `log`.
- **The MCP memory server**: `remember`, `recall` and `wake`, and no review or inspect tool.
- A scripted fake model, so everything runs offline with no keys.
- `docs/upstream-proposal.md`, the proposal for OpenClaw.
- 48 tests, and CI on Linux, macOS and Windows.

[0.2.0]: https://github.com/SanyamWadhwa07/memparole/releases/tag/v0.2.0
[0.1.0]: https://github.com/SanyamWadhwa07/memparole/releases/tag/v0.1.0
