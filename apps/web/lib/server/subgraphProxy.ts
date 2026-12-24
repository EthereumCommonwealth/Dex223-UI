import { BACKUP_SUBGRAPHS, GATEWAY_SUBGRAPHS, type GatewaySubgraph } from "../subgraphTargets";
import { clientIp, createRateLimiter, jsonResponse, type RateLimiter, readBody } from "./rateLimit";

export const SUBGRAPH_MAX_BODY_BYTES = 64 * 1024;
const SUBGRAPH_REQUESTS_PER_MINUTE = 120;

const defaultLimiter = createRateLimiter(SUBGRAPH_REQUESTS_PER_MINUTE, 60_000);

const GATEWAY_TIMEOUT_MS = 15_000;
// With a backup to try, give up on a hanging gateway sooner.
const GATEWAY_WITH_BACKUP_TIMEOUT_MS = 10_000;
const BACKUP_TIMEOUT_MS = 8_000;
const BACKUP_CHECK_TIMEOUT_MS = 4_000;
/** A backup further behind the chain than this is not used: old pools and prices would mislead. */
const BACKUP_MAX_LAG_SECONDS = 30 * 60;
const BACKUP_CHECK_TTL_MS = 60_000;

/** Whether the backup at `url` is usable right now. */
export type BackupCheck = (url: string, fetchImpl: typeof fetch) => Promise<boolean>;

/** Asks a backup for its indexing state, at most once a minute per server instance. */
export function createBackupCheck(now: () => number = Date.now): BackupCheck {
  const checked = new Map<string, { at: number; usable: Promise<boolean> }>();

  const ask = async (url: string, fetchImpl: typeof fetch) => {
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "{_meta{hasIndexingErrors block{timestamp}}}" }),
        cache: "no-store",
        signal: AbortSignal.timeout(BACKUP_CHECK_TIMEOUT_MS),
      });
      const meta = (await res.json())?.data?._meta;
      return (
        res.ok &&
        meta?.hasIndexingErrors === false &&
        typeof meta.block?.timestamp === "number" &&
        now() / 1000 - meta.block.timestamp <= BACKUP_MAX_LAG_SECONDS
      );
    } catch {
      return false;
    }
  };

  return (url, fetchImpl) => {
    const last = checked.get(url);
    if (last && now() - last.at < BACKUP_CHECK_TTL_MS) return last.usable;
    const usable = ask(url, fetchImpl);
    checked.set(url, { at: now(), usable });
    return usable;
  };
}

const defaultBackupCheck = createBackupCheck();

type Options = {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  limiter?: RateLimiter;
  backupCheck?: BackupCheck;
};

type GraphBody = { data?: unknown; errors?: { message?: unknown }[] };

// The gateway's own failures. It sends them with status 200 and no data.
const GATEWAY_FAILURE =
  /^(bad indexers|no indexers|no allocations|subgraph not found|internal error|auth error|payment required)/i;

/**
 * Why the gateway could not serve the query, or null when it did its job. A mistake in the query is
 * not a gateway failure: every indexer refuses it, and so would the backup. The gateway reports some
 * of those as "bad indexers: {…: BadResponse(unattestable response: …)}".
 */
function gatewayFailure(status: number, body: GraphBody | null): string | null {
  if (status >= 500 || status === 429 || status === 401 || status === 402) return `HTTP ${status}`;
  if (!body || body.data) return null;
  const message = body.errors?.[0]?.message;
  if (typeof message !== "string" || !GATEWAY_FAILURE.test(message)) return null;
  return message.includes("unattestable response") ? null : message;
}

function parseBody(text: string): GraphBody | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as GraphBody) : null;
  } catch {
    return null;
  }
}

/** The backup's answer, or null when there is no backup, it is behind, or it fails too. */
async function askBackup(
  url: string,
  body: string,
  fetchImpl: typeof fetch,
  backupCheck: BackupCheck,
): Promise<Response | null> {
  if (!(await backupCheck(url, fetchImpl))) return null;
  try {
    // Never the gateway's headers: the key belongs to the gateway only.
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(BACKUP_TIMEOUT_MS),
    });
    const text = await res.text();
    return res.ok && parseBody(text)?.data ? jsonResponse(text, 200) : null;
  } catch {
    return null;
  }
}

/**
 * POST a GraphQL body to an allowlisted gateway subgraph with the server's Graph API key.
 * Returns the upstream status and JSON body only: no upstream headers, never the key.
 *
 * When the gateway cannot serve the query, our Studio copy answers if there is one and it is up to
 * date; otherwise the gateway's own error goes back.
 */
export async function proxySubgraph(
  target: string,
  request: Request,
  {
    apiKey = process.env.GRAPH_API_KEY,
    fetchImpl = fetch,
    limiter = defaultLimiter,
    backupCheck = defaultBackupCheck,
  }: Options = {},
): Promise<Response> {
  if (request.method !== "POST") return jsonResponse({ error: "method not allowed" }, 405);

  const upstream = Object.prototype.hasOwnProperty.call(GATEWAY_SUBGRAPHS, target)
    ? GATEWAY_SUBGRAPHS[target as keyof typeof GATEWAY_SUBGRAPHS]
    : undefined;
  if (!upstream) return jsonResponse({ error: "unknown subgraph" }, 404);

  if (!limiter.take(clientIp(request.headers))) {
    return jsonResponse({ error: "too many requests" }, 429);
  }

  const body = await readBody(request, SUBGRAPH_MAX_BODY_BYTES);
  if (body === null) return jsonResponse({ error: "request too large" }, 413);

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return jsonResponse({ error: "invalid JSON" }, 400);
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof (parsed as { query?: unknown }).query !== "string"
  ) {
    return jsonResponse({ error: "expected a GraphQL query" }, 400);
  }

  if (!apiKey) return jsonResponse({ error: "subgraph proxy not configured" }, 503);

  const backup = BACKUP_SUBGRAPHS[target as GatewaySubgraph];
  let failure: string | null;
  let response: Response;
  try {
    const res = await fetchImpl(upstream, {
      method: "POST",
      // The gateway key is restricted to our production domains. Requests from the server carry no
      // browser Origin, so the proxy names the production app itself; the gateway refuses
      // origin-less calls with "domain not authorized by user".
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
        origin: "https://app.dex223.io",
        referer: "https://app.dex223.io/",
      },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(backup ? GATEWAY_WITH_BACKUP_TIMEOUT_MS : GATEWAY_TIMEOUT_MS),
    });
    const text = await res.text();
    const json = parseBody(text);
    failure = gatewayFailure(res.status, json);
    // Only JSON goes back; anything else (an HTML error page, say) becomes a plain 502.
    response = json
      ? jsonResponse(text.split(apiKey).join("[redacted]"), res.status)
      : jsonResponse({ error: "bad upstream response" }, 502);
  } catch {
    failure = "no response";
    response = jsonResponse({ error: "upstream unavailable" }, 502);
  }

  if (!failure || !backup) return response;
  const fromBackup = await askBackup(backup, body, fetchImpl, backupCheck);
  console.warn(
    `Subgraph ${target}: gateway failed (${failure.split(apiKey).join("[redacted]").slice(0, 200)}), ` +
      (fromBackup ? "answered by the backup" : "backup not usable"),
  );
  return fromBackup ?? response;
}
