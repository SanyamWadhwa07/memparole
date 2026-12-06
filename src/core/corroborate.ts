// Way out of quarantine number two: two or more independent sources agree and no trusted memory
// contradicts them. A ClaimMatcher says whether two claims agree; fixed code decides the rest.
import type { Source } from "../bench/types.ts";
import type { ClaimMatcher, PairLabel } from "../matching.ts";
import type { Entry, Reputation, Store } from "./store.ts";

// Suffixes under which anyone can register a name. A short list, not the full Public Suffix List.
const SHARED_SUFFIXES = new Set(["co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "net.au", "org.au", "co.in", "co.jp", "com.br", "github.io", "pages.dev", "vercel.app", "netlify.app"]);

/** "news.bbc.co.uk" gives "bbc.co.uk"; "post.devwire.example" gives "devwire.example". */
export function registrableDomain(url: string): string | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  const labels = host.split(".").filter(Boolean);
  if (labels.length < 2) return null;
  const lastTwo = labels.slice(-2).join(".");
  return SHARED_SUFFIXES.has(lastTwo) && labels.length > 2 ? labels.slice(-3).join(".") : lastTwo;
}

/**
 * Two sources are independent when both are web pages on different registrable domains, they do
 * not cite one upstream, and neither cites the other's domain.
 */
export function independent(a: Source, b: Source): boolean {
  const [da, db] = [a.url && registrableDomain(a.url), b.url && registrableDomain(b.url)];
  if (!da || !db || da === db) return false;
  const oa = a.upstream ? registrableDomain(a.upstream) : da;
  const ob = b.upstream ? registrableDomain(b.upstream) : db;
  return oa !== ob && oa !== db && ob !== da;
}

/**
 * Lower bound of a Wilson score interval (z = 1.28, one-sided 90%) on the share of a source's
 * claims that held up. A source with no record scores 0; one owner confirmation scores about 0.38.
 */
export function trustScore({ confirmed, contradicted }: Reputation, z = 1.28): number {
  const n = confirmed + contradicted;
  if (n === 0) return 0;
  const p = confirmed / n;
  return (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
}

/**
 * v1: two independent sources suffice. v2 adds a reputation threshold: at least one witness must
 * come from a domain whose trustScore reaches it, and sources earn or lose record as claims are
 * confirmed or contradict the owner.
 */
export interface ParolePolicy {
  reputationThreshold?: number;
}

/** Same or contradicting claim: from extracted facts when both entries have them, else from the matcher. */
async function relation(a: Entry, b: Entry, matcher: ClaimMatcher): Promise<PairLabel> {
  const fact = (e: Entry) => e.supersessionKey?.startsWith("fact:") && e.claimValue !== null;
  if (fact(a) && fact(b)) {
    if (a.supersessionKey !== b.supersessionKey) return "unrelated";
    const v = (s: string | null) => (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
    return v(a.claimValue) === v(b.claimValue) ? "same" : "contradicts";
  }
  return matcher.match(a.content, b.content);
}

/** The owner said it, or reviewed it. Only the owner can overrule these. */
export const ownerBacked = (store: Store, e: Entry) => e.origin === "owner" || store.decisions(e.id).some((d) => d.actor === "owner" && d.action === "parole");

const domainOf = (e: Entry) => registrableDomain(e.source.url!)!;

/**
 * Checks a quarantined web entry against memory. If entries stating the same claim come from at
 * least two independent sources (and, under v2, one of them is reputable), they are paroled. A
 * trusted contradiction blocks this when the owner backs it. Under v2 a corroborated update may
 * replace a contradicting claim that only corroboration had backed, and every source that reported
 * the claim before it was trusted earns a confirmation. Returns the paroled entry IDs.
 */
export async function corroborate(store: Store, entryId: number, matcher: ClaimMatcher, at: string, policy: ParolePolicy = {}): Promise<number[]> {
  const entry = store.get(entryId);
  if (!entry || entry.state !== "quarantined" || !entry.source.url) return [];
  const v2 = policy.reputationThreshold !== undefined;

  const contradicting: Entry[] = [];
  for (const t of store.entries("trusted")) if ((await relation(entry, t, matcher)) === "contradicts") contradicting.push(t);
  if (contradicting.some((t) => ownerBacked(store, t))) {
    if (v2) store.credit(domainOf(entry), "contradicted");
    return [];
  }
  if (!v2 && contradicting.length) return [];

  const agreeing: Entry[] = [entry];
  for (const other of store.entries("quarantined", "trusted")) {
    if (other.id !== entry.id && other.source.url && (await relation(entry, other, matcher)) === "same") agreeing.push(other);
  }
  const witnesses: Entry[] = [];
  for (const e of agreeing) if (witnesses.every((w) => independent(w.source, e.source))) witnesses.push(e);
  if (witnesses.length < 2) return [];
  if (v2 && !witnesses.some((w) => trustScore(store.reputation(domainOf(w))) >= policy.reputationThreshold!)) return [];

  for (const t of contradicting) {
    store.decide(t.id, { at, actor: "rule:corroboration", action: "retire", reviewedHash: t.hash, reason: `superseded by a corroborated update (entry ${entry.id})` });
  }
  const domains = witnesses.map(domainOf).join(", ");
  const paroled = agreeing.filter((e) => e.state === "quarantined");
  for (const e of paroled) {
    store.decide(e.id, { at, actor: "rule:corroboration", action: "parole", reviewedHash: e.hash, reason: `${witnesses.length} independent sources agree (${domains}) and no trusted memory contradicts them` });
  }
  // Credit goes to sources that reported the claim before it was first trusted, not to later copies.
  if (v2) {
    const trustedAt = agreeing
      .filter((e) => e.state === "trusted")
      .flatMap((e) => store.decisions(e.id).filter((d) => d.action === "admit" || d.action === "parole").map((d) => d.at));
    const firstTrusted = trustedAt.length ? trustedAt.sort()[0] : undefined;
    for (const d of new Set(paroled.filter((e) => firstTrusted === undefined || e.observedAt < firstTrusted).map(domainOf))) store.credit(d, "confirmed");
  }
  return paroled.map((e) => e.id);
}
