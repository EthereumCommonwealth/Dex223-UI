import { createRateLimiter } from "./rateLimit";

/** A second copy of a subgraph, and the build (deployment ID) it must be running to be used. */
export type SubgraphBackup = { url: string; deployment: string };

/** How far behind the chain an answer may be when it is read. It is then reused for a minute. */
const MAX_LAG_SECONDS = 2 * 60;
/** Build and indexing errors rarely change. Freshness is checked on every answer. */
const STATE_TTL_MS = 5 * 60_000;
/** After a failed request, leave the backup alone this long, then check it again. */
const NO_ANSWER_TTL_MS = 5_000;
const UNUSABLE_TTL_MS = 60_000;
// Longer than the 30 seconds between the pages' own refreshes.
const ANSWER_TTL_MS = 60_000;
const MAX_CACHED_ANSWERS = 100;
/** Studio allows 3,000 queries a day. Caps what one server instance, and one visitor, spends. */
const QUERIES_PER_MINUTE = 40;
const QUERIES_PER_MINUTE_PER_IP = 20;
const CHECK_TIMEOUT_MS = 4_000;
const QUERY_TIMEOUT_MS = 8_000;

type State = "usable" | "unusable" | "no answer";
type Entry<T> = { at: number; ttl: number; value: Promise<T> };

/** The backup's answer as JSON text, or null when it cannot give a current one. */
export type AskBackup = (
  backup: SubgraphBackup,
  body: string,
  ip: string,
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

/**
 * `data` is undefined when the backup refused the query itself. Throws when it could not answer.
 * Never sends the gateway's headers: its key is for the gateway only.
 */
async function query(fetchImpl: typeof fetch, url: string, body: string, timeoutMs: number) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  const json = JSON.parse(text);
  if (!res.ok || !(json?.data || json?.errors)) throw new Error("no answer");
  return { text, data: json.data, indexedAt: indexedAt(res.headers) };
}

export function createBackupClient(now: () => number = Date.now): AskBackup {
  const states = new Map<string, Entry<State>>();
  const answers = new Map<string, Entry<string | null>>();
  const quota = createRateLimiter(QUERIES_PER_MINUTE, 60_000);
  const quotaPerIp = createRateLimiter(QUERIES_PER_MINUTE_PER_IP, 60_000);
  const fresh = (entry?: Entry<unknown>) => Boolean(entry && now() - entry.at < entry.ttl);

  const answerKey = (backup: SubgraphBackup, body: string) => `${backup.url}\n${body}`;
  const isCurrent = (blockTime: number | null) =>
    blockTime !== null && now() / 1000 - blockTime <= MAX_LAG_SECONDS;

  const readState = async (backup: SubgraphBackup, fetchImpl: typeof fetch): Promise<State> => {
    try {
      const body = JSON.stringify({
        query: "{_meta{deployment hasIndexingErrors}}",
      });
      const answer = await query(fetchImpl, backup.url, body, CHECK_TIMEOUT_MS);
      const meta = answer.data?._meta;
      if (!meta) return "no answer";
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
    try {
      const answer = await query(fetchImpl, backup.url, body, QUERY_TIMEOUT_MS);
      if (answer.data && isCurrent(answer.indexedAt)) return answer.text;
      answers.delete(answerKey(backup, body));
      // Refused: nothing wrong with the backup, but nothing to serve either.
      if (!answer.data) return null;
    } catch {
      // Down, or out of its daily quota.
      answers.delete(answerKey(backup, body));
    }
    states.set(backup.url, {
      at: now(),
      ttl: NO_ANSWER_TTL_MS,
      value: Promise.resolve<State>("no answer"),
    });
    return null;
  };

  return async (backup, body, ip, fetchImpl) => {
    // The same query from many tabs costs one request.
    const key = answerKey(backup, body);
    const known = answers.get(key);
    if (known && fresh(known)) return known.value;

    if ((await stateOf(backup, fetchImpl)) !== "usable") return null;
    // Another request may have asked while the state was being read.
    const asked = answers.get(key);
    if (asked && fresh(asked)) return asked.value;

    if (!quotaPerIp.take(ip, 1, now()) || !quota.take(backup.url, 1, now())) return null;
    answers.forEach((entry, k) => {
      if (!fresh(entry)) answers.delete(k);
    });
    if (answers.size >= MAX_CACHED_ANSWERS) answers.clear();
    const entry = { at: now(), ttl: ANSWER_TTL_MS, value: read(backup, body, fetchImpl) };
    answers.set(key, entry);
    return entry.value;
  };
}
