import { BACKUP_SUBGRAPHS, GATEWAY_SUBGRAPHS, type GatewaySubgraph } from "../subgraphTargets";
import { clientIp, createRateLimiter, jsonResponse, type RateLimiter, readBody } from "./rateLimit";
import { type AskBackup, createBackupClient } from "./subgraphBackup";

export const SUBGRAPH_MAX_BODY_BYTES = 64 * 1024;
const SUBGRAPH_REQUESTS_PER_MINUTE = 120;

const defaultLimiter = createRateLimiter(SUBGRAPH_REQUESTS_PER_MINUTE, 60_000);

const askStudioBackup = createBackupClient();

type Options = {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  limiter?: RateLimiter;
  askBackup?: AskBackup;
};

type GraphBody = { data?: unknown; errors?: { message?: unknown }[] };

// The gateway's own failures. It sends them with status 200 and no data.
const GATEWAY_FAILURE =
  /^(bad indexers|no indexers|no allocations|subgraph not found|internal error|auth error|payment required)/i;

// Mistakes in the query that the gateway reports as "bad indexers", because every indexer refuses
// them. The backup would refuse them too.
const QUERY_MISTAKE =
  /argument must be|has no field|no value provided|invalid value provided|missing block|expected value at line/i;

// Queries the page answers from the chain itself when they fail, which beats a delayed copy:
// PoolsState holds the prices swaps and positions are built on (hooks/useFetchPoolsData.ts).
const READ_FROM_CHAIN_INSTEAD = new Set(["PoolsState"]);

/** Why the gateway could not serve the query, or null when it did its job. */
function gatewayFailure(status: number, body: GraphBody | null): string | null {
  if (status >= 500 || status === 429 || status === 401 || status === 402) return `HTTP ${status}`;
  if (!body || body.data) return null;
  const message = body.errors?.[0]?.message;
  if (typeof message !== "string" || !GATEWAY_FAILURE.test(message)) return null;
  return QUERY_MISTAKE.test(message) ? null : message;
}

function parseBody(text: string): GraphBody | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as GraphBody) : null;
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
    askBackup = askStudioBackup,
  }: Options = {},
): Promise<Response> {
  if (request.method !== "POST") return jsonResponse({ error: "method not allowed" }, 405);

  const upstream = Object.prototype.hasOwnProperty.call(GATEWAY_SUBGRAPHS, target)
    ? GATEWAY_SUBGRAPHS[target as keyof typeof GATEWAY_SUBGRAPHS]
    : undefined;
  if (!upstream) return jsonResponse({ error: "unknown subgraph" }, 404);

  const ip = clientIp(request.headers);
  if (!limiter.take(ip)) {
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

  const operation = (parsed as { operationName?: unknown }).operationName;
  const backup =
    typeof operation === "string" && READ_FROM_CHAIN_INSTEAD.has(operation)
      ? undefined
      : BACKUP_SUBGRAPHS[target as GatewaySubgraph];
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
      signal: AbortSignal.timeout(15_000),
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
  const fromBackup = await askBackup(backup, body, ip, fetchImpl);
  // Upstream text, so no key and no line breaks that could pass for another log line.
  const reason = failure
    .split(apiKey)
    .join("[redacted]")
    .replace(/[^\x20-\x7e]+/g, " ");
  console.warn(
    `Subgraph ${target}: gateway failed (${reason.slice(0, 200)}), ` +
      (fromBackup ? "answered by the backup" : "backup not usable"),
  );
  return fromBackup ? jsonResponse(fromBackup, 200) : response;
}
