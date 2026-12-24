import { createRateLimiter } from "./rateLimit";

/** A second copy of a subgraph, and the build (deployment ID) it must be running to be used. */
export type SubgraphBackup = { url: string; deployment: string };

/**
 * How far behind the chain a backup may be. Kept short: when a query fails, the app reads pool
 * prices from the chain itself, so an old answer would be worse than none.
 */
const MAX_LAG_SECONDS = 2 * 60;
/** Build and indexing errors rarely change. Freshness is checked on every answer. */
const STATE_TTL_MS = 5 * 60_000;
/** A check that got no answer says nothing about the backup, so ask again soon. */
const NO_ANSWER_TTL_MS = 5_000;
const UNUSABLE_TTL_MS = 60_000;
const ANSWER_TTL_MS = 30_000;
const MAX_CACHED_ANSWERS = 100;
/** Studio allows 3,000 queries a day. Caps what one server instance spends of them. */
const QUERIES_PER_MINUTE = 20;
const CHECK_TIMEOUT_MS = 4_000;
const QUERY_TIMEOUT_MS = 8_000;

type State = "usable" | "unusable" | "no answer";
type Entry<T> = { at: number; ttl: number; value: Promise<T> };

/** The backup's answer as JSON text, or null when it cannot give a current one. */
export type AskBackup = (
  backup: SubgraphBackup,
  body: string,
  fetchImpl: typeof fetch,
) => Promise<string | null>;

/** Block time (seconds) the answer was read at, from Studio's `graph-indexed` header. */
function indexedAt(headers: Headers): number | null {
  try {
    const timestamp = JSON.parse(headers.get("graph-indexed") ?? "null")?.timestamp;
    return typeof timestamp === "number" ? timestamp : null;
  } catch {
    return null;
  }
}

/** Never sends the gateway's headers: its key is for the gateway only. */
async function query(fetchImpl: typeof fetch, url: string, body: string, timeoutMs: number) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  const data = res.ok ? JSON.parse(text)?.data : undefined;
  return data ? { text, data, indexedAt: indexedAt(res.headers) } : null;
}

export function createBackupClient(now: () => number = Date.now): AskBackup {
  const states = new Map<string, Entry<State>>();
  const answers = new Map<string, Entry<string | null>>();
  const quota = createRateLimiter(QUERIES_PER_MINUTE, 60_000);
  const fresh = (entry?: Entry<unknown>) => Boolean(entry && now() - entry.at < entry.ttl);

  const isCurrent = (blockTime: number | null) =>
    blockTime !== null && now() / 1000 - blockTime <= MAX_LAG_SECONDS;

  const readState = async (backup: SubgraphBackup, fetchImpl: typeof fetch): Promise<State> => {
    try {
      const body = JSON.stringify({
        query: "{_meta{deployment hasIndexingErrors}}",
      });
      const answer = await query(fetchImpl, backup.url, body, CHECK_TIMEOUT_MS);
      const meta = answer?.data._meta;
      if (!answer || !meta) return "no answer";
      const usable =
        meta.deployment === backup.deployment &&
        meta.hasIndexingErrors === false &&
        isCurrent(answer.indexedAt);
      return usable ? "usable" : "unusable";
    } catch {
      return "no answer";
    }
  };

  const stateOf = (backup: SubgraphBackup, fetchImpl: typeof fetch) => {
    const known = states.get(backup.url);
    if (known && fresh(known)) return known.value;
    const entry: Entry<State> = {
      at: now(),
      ttl: STATE_TTL_MS,
      value: readState(backup, fetchImpl),
    };
    states.set(backup.url, entry);
    void entry.value.then((state) => {
      if (state === "no answer") entry.ttl = NO_ANSWER_TTL_MS;
      if (state === "unusable") entry.ttl = UNUSABLE_TTL_MS;
    });
    return entry.value;
  };

  const read = async (backup: SubgraphBackup, body: string, fetchImpl: typeof fetch) => {
    if (!quota.take(backup.url, 1, now())) return null;
    try {
      const answer = await query(fetchImpl, backup.url, body, QUERY_TIMEOUT_MS);
      return answer && isCurrent(answer.indexedAt) ? answer.text : null;
    } catch {
      return null;
    }
  };

  return async (backup, body, fetchImpl) => {
    if ((await stateOf(backup, fetchImpl)) !== "usable") return null;

    // The same query from many tabs costs one request.
    const key = `${backup.url}\n${body}`;
    const known = answers.get(key);
    if (known && fresh(known)) return known.value;

    answers.forEach((entry, k) => {
      if (!fresh(entry)) answers.delete(k);
    });
    if (answers.size >= MAX_CACHED_ANSWERS) answers.clear();
    const entry = { at: now(), ttl: ANSWER_TTL_MS, value: read(backup, body, fetchImpl) };
    answers.set(key, entry);
    const text = await entry.value;
    if (text === null && answers.get(key) === entry) answers.delete(key);
    return text;
  };
}
