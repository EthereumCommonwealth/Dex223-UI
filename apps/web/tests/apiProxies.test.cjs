// Regression tests for the server-side key proxies (bounty #71 Alchemy, #72 The Graph): the API keys
// stay on the server, only allowlisted targets and methods pass, and responses never carry a key.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const cache = new Map();
function load(file) {
  const filename = path.resolve(root, file.endsWith(".ts") ? file : `${file}.ts`);
  if (cache.has(filename)) return cache.get(filename);
  const mod = { exports: {} };
  cache.set(filename, mod.exports);
  const out = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  new Function("require", "module", "exports", out)(
    (name) =>
      name.startsWith(".") ? load(path.join(path.dirname(filename), name)) : require(name),
    mod,
    mod.exports,
  );
  Object.assign(cache.get(filename), mod.exports);
  return mod.exports;
}

const { proxySubgraph } = load("lib/server/subgraphProxy");
const { createBackupClient } = load("lib/server/subgraphBackup");
const { BACKUP_SUBGRAPHS } = load("lib/subgraphTargets");
const { proxyRpc, RPC_MAX_LOG_RANGE } = load("lib/server/rpcProxy");
const { createRateLimiter } = load("lib/server/rateLimit");

const GRAPH_KEY = "graph-test-key-0123456789abcdef";
const ALCHEMY_KEY = "alchemy-test-key-0123456789";
const INFURA_KEY = "infura-test-key-0123456789";
const env = { ALCHEMY_API_KEY: ALCHEMY_KEY, INFURA_API_KEY: INFURA_KEY };
const roomy = () => createRateLimiter(1_000_000, 60_000);

function post(body, headers = {}) {
  return new Request("https://app.example/api", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function recordingFetch(reply) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return reply(String(url), init, calls.length);
  };
  return { calls, fetchImpl };
}

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", "x-upstream-secret": "leak" },
  });

async function assertNoKey(res) {
  const text = await res.clone().text();
  for (const key of [GRAPH_KEY, ALCHEMY_KEY, INFURA_KEY])
    assert.ok(!text.includes(key), "key in body");
  const headerDump = JSON.stringify([...res.headers.entries()]);
  for (const key of [GRAPH_KEY, ALCHEMY_KEY, INFURA_KEY])
    assert.ok(!headerDump.includes(key), "key in headers");
  assert.equal(res.headers.get("x-upstream-secret"), null, "upstream headers passed through");
  assert.equal(res.headers.get("cache-control"), "no-store");
}

test("subgraph: unknown target is 404 and never reaches upstream", async () => {
  const { calls, fetchImpl } = recordingFetch(() => json({}));
  const res = await proxySubgraph("someone-elses-subgraph", post({ query: "{ x }" }), {
    apiKey: GRAPH_KEY,
    fetchImpl,
    limiter: roomy(),
  });
  assert.equal(res.status, 404);
  assert.equal(calls.length, 0);
});

test("subgraph: adds the server key upstream, returns only the JSON body", async () => {
  const { calls, fetchImpl } = recordingFetch(() => json({ data: { echo: GRAPH_KEY } }));
  const res = await proxySubgraph("exchange-mainnet", post({ query: "{ factories { id } }" }), {
    apiKey: GRAPH_KEY,
    fetchImpl,
    limiter: roomy(),
  });
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/gateway\.thegraph\.com\//);
  assert.equal(calls[0].init.headers.authorization, `Bearer ${GRAPH_KEY}`);
  await assertNoKey(res);
});

test("subgraph: oversized body is 413", async () => {
  const { calls, fetchImpl } = recordingFetch(() => json({}));
  const big = JSON.stringify({ query: `{ x } #${"a".repeat(70 * 1024)}` });
  const res = await proxySubgraph("exchange-mainnet", post(big), {
    apiKey: GRAPH_KEY,
    fetchImpl,
    limiter: roomy(),
  });
  assert.equal(res.status, 413);
  assert.equal(calls.length, 0);
});

test("subgraph: GET, missing key and rate limit are refused", async () => {
  const { fetchImpl } = recordingFetch(() => json({}));
  const get = new Request("https://app.example/api", { method: "GET" });
  assert.equal(
    (await proxySubgraph("exchange-mainnet", get, { apiKey: GRAPH_KEY, fetchImpl })).status,
    405,
  );
  const noKey = await proxySubgraph("exchange-mainnet", post({ query: "{ x }" }), {
    apiKey: "",
    fetchImpl,
    limiter: roomy(),
  });
  assert.equal(noKey.status, 503);
  const limiter = createRateLimiter(1, 60_000);
  const opts = { apiKey: GRAPH_KEY, fetchImpl, limiter };
  assert.equal(
    (await proxySubgraph("exchange-mainnet", post({ query: "{ x }" }), opts)).status,
    200,
  );
  assert.equal(
    (await proxySubgraph("exchange-mainnet", post({ query: "{ x }" }), opts)).status,
    429,
  );
});

// --- Subgraph backup (our Studio copy) when the gateway cannot answer ---

const QUERY = { query: "{ pools { id } }" };
const NO_INDEXER = {
  errors: [
    { message: "bad indexers: {0x0a015d9e17d3978164486473a2ddbb654418db07: BadResponse(400)}" },
  ],
};

// `gateway` answers the gateway call; the backup is `lag` seconds behind the chain.
const BUILD = BACKUP_SUBGRAPHS["exchange-mainnet"].deployment;
function withBackup({ gateway, backup, check, clock = Date.now, ...state }) {
  const { lag = 20, answerLag = lag, hasIndexingErrors = false, deployment = BUILD } = state;
  const seen = { gateway: 0, check: 0, backup: 0, calls: [] };
  const studio = (value, behind) =>
    new Response(JSON.stringify(value), {
      headers: {
        "graph-indexed": JSON.stringify({ timestamp: Math.floor(clock() / 1000) - behind }),
        "x-upstream-secret": "leak",
      },
    });
  const fetchImpl = async (url, init) => {
    seen.calls.push({ url: String(url), init });
    if (String(url).startsWith("https://gateway.thegraph.com/")) {
      seen.gateway += 1;
      return gateway();
    }
    assert.match(String(url), /^https:\/\/api\.studio\.thegraph\.com\/query\/1760635\//);
    if (init.body.includes("_meta")) {
      seen.check += 1;
      if (check) check(seen.check);
      return studio({ data: { _meta: { deployment, hasIndexingErrors } } }, lag);
    }
    seen.backup += 1;
    const answer = () => studio({ data: { pools: [{ id: "0xbackup" }] } }, answerLag);
    return backup ? backup(answer) : answer();
  };
  const options = {
    apiKey: GRAPH_KEY,
    fetchImpl,
    limiter: roomy(),
    askBackup: createBackupClient(clock),
  };
  const ask = (target = "exchange-mainnet", query = QUERY, ip = "203.0.113.7") =>
    proxySubgraph(target, post(query, { "x-forwarded-for": ip }), options);
  return { seen, ask };
}

const quiet = async (run) => {
  const original = console.warn;
  const lines = [];
  console.warn = (line) => lines.push(String(line));
  try {
    await run(lines);
  } finally {
    console.warn = original;
  }
};

test("subgraph backup: answers when the gateway fails, and never gets the key", async () => {
  const failures = {
    "bad indexers": () => json(NO_INDEXER),
    "indexer database error": () =>
      json({
        errors: [
          { message: "bad indexers: {0x0a: BadResponse(unattestable response: Store error: x)}" },
        ],
      }),
    "HTTP 500": () => json({ error: "x" }, 500),
    "HTML 502": () => new Response("<html>", { status: 502 }),
    "HTTP 429": () => json({ error: "slow down" }, 429),
    "HTTP 402": () => json({ error: "payment required" }, 402),
    "auth error": () => json({ errors: [{ message: `auth error: ${GRAPH_KEY}` }] }),
    "network error": () => {
      throw new Error("ECONNRESET");
    },
  };
  for (const [name, gateway] of Object.entries(failures)) {
    await quiet(async (lines) => {
      const { seen, ask } = withBackup({ gateway });
      const res = await ask();
      assert.equal(res.status, 200, name);
      assert.deepEqual((await res.clone().json()).data, { pools: [{ id: "0xbackup" }] }, name);
      await assertNoKey(res);
      for (const { url, init } of seen.calls.slice(1)) {
        assert.ok(!JSON.stringify([url, init]).includes(GRAPH_KEY), `${name}: key sent to backup`);
        assert.equal(init.headers.authorization, undefined, name);
      }
      assert.equal(lines.length, 1, name);
      assert.ok(!lines[0].includes(GRAPH_KEY), `${name}: key in the log`);
    });
  }
});

test("subgraph backup: not asked when the gateway answered or the query is at fault", async () => {
  const answers = {
    data: () => json({ data: { pools: [] } }),
    "partial data": () => json({ data: { pools: [] }, errors: [{ message: "bad indexers: x" }] }),
    "unknown field": () => json({ errors: [{ message: "Type `Pool` has no field `nope`" }] }),
    "first too large": () =>
      json({
        errors: [
          {
            message:
              "bad indexers: {0x0a: BadResponse(unattestable response: The `first` argument must be between 0 and 1000, but is 5000)}",
          },
        ],
      }),
    "future block": () =>
      json({
        errors: [{ message: "bad indexers: {0x0a: Unavailable(missing block: 9, latest: 8)}" }],
      }),
    "firewall page": () => new Response("<!DOCTYPE html>", { status: 403 }),
  };
  for (const [name, gateway] of Object.entries(answers)) {
    const { seen, ask } = withBackup({ gateway });
    await ask();
    assert.deepEqual([seen.gateway, seen.check, seen.backup], [1, 0, 0], name);
  }
});

test("subgraph backup: skipped when it is behind, has indexing errors or runs another build", async () => {
  for (const state of [{ lag: 121 }, { hasIndexingErrors: true }, { deployment: "QmOther" }]) {
    await quiet(async () => {
      const { seen, ask } = withBackup({ gateway: () => json(NO_INDEXER), ...state });
      const res = await ask();
      assert.equal(seen.backup, 0);
      assert.deepEqual(await res.json(), NO_INDEXER);
    });
  }
});

test("subgraph backup: when it fails too, the gateway's own error goes back", async () => {
  const replies = {
    // Studio answers an unknown version with 200 and no data.
    "not found": () => json({ message: "Not found" }),
    limited: () => json({ error: "rate limit" }, 429),
    html: () => new Response("<html>", { status: 200 }),
    down: () => {
      throw new Error("ECONNRESET");
    },
  };
  for (const [name, backup] of Object.entries(replies)) {
    await quiet(async () => {
      const res = await withBackup({ gateway: () => json(NO_INDEXER), backup }).ask();
      assert.equal(res.status, 200, name);
      assert.deepEqual(await res.json(), NO_INDEXER, name);
    });
  }
});

test("subgraph backup: identical queries share one request for a minute", async () => {
  await quiet(async () => {
    let now = Date.now();
    const { seen, ask } = withBackup({ gateway: () => json(NO_INDEXER), clock: () => now });
    const [first, second] = await Promise.all([ask(), ask()]);
    assert.deepEqual(await first.json(), await second.json());
    assert.deepEqual([seen.check, seen.backup], [1, 1]);
    await ask("exchange-mainnet", { query: "{ tokens { id } }" });
    assert.deepEqual([seen.check, seen.backup], [1, 2]);
    now += 61_000;
    await ask();
    assert.deepEqual([seen.check, seen.backup], [1, 3]);
    now += 5 * 60_000;
    await ask();
    assert.deepEqual([seen.check, seen.backup], [2, 4]);
  });
});

test("subgraph backup: an answer that has fallen behind since the check is not used", async () => {
  const cases = {
    behind: { answerLag: 121 },
    "no block time": { backup: () => json({ data: { pools: [] } }) },
  };
  for (const [name, state] of Object.entries(cases)) {
    await quiet(async () => {
      const { seen, ask } = withBackup({ gateway: () => json(NO_INDEXER), ...state });
      assert.deepEqual(await (await ask()).json(), NO_INDEXER, name);
      assert.equal(seen.backup, 1, name);
    });
  }
});

test("subgraph backup: a check without an answer is repeated after seconds", async () => {
  await quiet(async () => {
    let now = Date.now();
    const { seen, ask } = withBackup({
      gateway: () => json(NO_INDEXER),
      clock: () => now,
      check: (n) => {
        if (n === 1) throw new Error("timeout");
      },
    });
    assert.deepEqual(await (await ask()).json(), NO_INDEXER);
    now += 6_000;
    assert.ok((await (await ask()).json()).data);
    assert.equal(seen.check, 2);
  });
});

test("subgraph backup: upstream text cannot add a line to the log", async () => {
  await quiet(async (lines) => {
    const message = "bad indexers: x\nSubgraph fake: all good\u2028\u001b[31m";
    await withBackup({ gateway: () => json({ errors: [{ message }] }) }).ask();
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^[\x20-\x7e]+$/);
  });
});

test("subgraph backup: at most 20 queries a minute per visitor and 40 per instance", async () => {
  await quiet(async () => {
    const { seen, ask } = withBackup({ gateway: () => json(NO_INDEXER) });
    let n = 0;
    const answered = async (ip) => {
      n += 1;
      const query = { query: `{ pools(skip: ${n}) { id } }` };
      return Boolean((await (await ask("exchange-mainnet", query, ip)).json()).data);
    };
    for (let i = 0; i < 25; i += 1) assert.equal(await answered("198.51.100.1"), i < 20);
    assert.equal(await answered("198.51.100.2"), true, "another visitor is still served");
    for (let i = 0; i < 60; i += 1) await answered(`192.0.2.${i}`);
    assert.equal(seen.backup, 40);
  });
});

test("subgraph backup: rests for seconds after a failed query, not after a refused one", async () => {
  await quiet(async () => {
    let now = Date.now();
    const other = { query: "{ tokens { id } }" };
    const options = { gateway: () => json(NO_INDEXER), clock: () => now };
    let limited = false;
    const down = withBackup({
      ...options,
      backup: (answer) => (limited ? json({ error: "rate limit" }, 429) : answer()),
    });
    await down.ask("exchange-mainnet", { query: "{ bundles { id } }" });
    limited = true;
    await down.ask();
    await down.ask("exchange-mainnet", other);
    assert.deepEqual([down.seen.check, down.seen.backup], [1, 2]);
    const cached = await down.ask("exchange-mainnet", { query: "{ bundles { id } }" });
    assert.ok((await cached.json()).data, "an answer from before is still served");
    now += 6_000;
    await down.ask();
    assert.deepEqual([down.seen.check, down.seen.backup], [2, 3]);

    const refused = () => json({ errors: [{ message: "Type `Pool` has no field `nope`" }] });
    const up = withBackup({ ...options, backup: refused });
    await up.ask();
    await up.ask("exchange-mainnet", other);
    assert.deepEqual([up.seen.check, up.seen.backup], [1, 2]);
  });
});

test("subgraph backup: pool prices are left to the chain", async () => {
  const query = { operationName: "PoolsState", query: "query PoolsState { pools { id } }" };
  const { seen, ask } = withBackup({ gateway: () => json(NO_INDEXER) });
  assert.deepEqual(await (await ask("exchange-mainnet", query)).json(), NO_INDEXER);
  assert.deepEqual([seen.check, seen.backup], [0, 0]);
  const hook = fs.readFileSync(path.join(root, "hooks/useFetchPoolsData.ts"), "utf8");
  assert.match(hook, /query PoolsState\(/, "the hook's query was renamed");
});

test("subgraph backup: a target without one returns the gateway's error", async () => {
  const { seen, ask } = withBackup({ gateway: () => json(NO_INDEXER) });
  const res = await ask("autolisting-mainnet");
  assert.deepEqual(await res.json(), NO_INDEXER);
  assert.deepEqual([seen.check, seen.backup], [0, 0]);
});

test("rpc: disallowed method is refused before any upstream call", async () => {
  const { calls, fetchImpl } = recordingFetch(() => json({ jsonrpc: "2.0", id: 1, result: "0x1" }));
  for (const method of ["debug_traceTransaction", "eth_newFilter", "admin_peers", "trace_block"]) {
    const res = await proxyRpc("sepolia", post({ jsonrpc: "2.0", id: 1, method, params: [] }), {
      env,
      fetchImpl,
      limiter: roomy(),
    });
    assert.equal(res.status, 400, method);
  }
  // One bad call in a batch refuses the whole batch.
  const batch = [
    { jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] },
    { jsonrpc: "2.0", id: 2, method: "debug_traceCall", params: [] },
  ];
  assert.equal(
    (await proxyRpc("sepolia", post(batch), { env, fetchImpl, limiter: roomy() })).status,
    400,
  );
  assert.equal(calls.length, 0);
});

test("rpc: mainnet goes to Alchemy mainnet only, and without a key it is 503", async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(String(url));
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x1" }), { status: 200 });
  };
  const call = { jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] };
  const env = { ALCHEMY_API_KEY: "k".repeat(32) };
  const res = await proxyRpc("mainnet", post(call), { env, fetchImpl, limiter: roomy() });
  assert.equal(res.status, 200);
  assert.equal(seen.length, 1);
  assert.match(seen[0], /^https:\/\/eth-mainnet\.g\.alchemy\.com\/v2\//);
  assert.ok(!(await res.text()).includes("k".repeat(32)));
  const none = await proxyRpc("mainnet", post(call), { env: {}, fetchImpl, limiter: roomy() });
  assert.equal(none.status, 503);
});

test("rpc: unknown chain 404, oversized body 413, oversized batch 400", async () => {
  const { calls, fetchImpl } = recordingFetch(() => json({ jsonrpc: "2.0", id: 1, result: "0x1" }));
  const call = { jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] };
  assert.equal(
    (await proxyRpc("mainnet-archive", post(call), { env, fetchImpl, limiter: roomy() })).status,
    404,
  );
  const big = JSON.stringify({ ...call, params: ["0x" + "ab".repeat(200 * 1024)] });
  assert.equal(
    (await proxyRpc("sepolia", post(big), { env, fetchImpl, limiter: roomy() })).status,
    413,
  );
  const batch = Array.from({ length: 21 }, (_, i) => ({ ...call, id: i }));
  assert.equal(
    (await proxyRpc("sepolia", post(batch), { env, fetchImpl, limiter: roomy() })).status,
    400,
  );
  assert.equal(calls.length, 0);
});

test("rpc: eth_getLogs needs a numeric, bounded range", async () => {
  const { fetchImpl } = recordingFetch(() => json({ jsonrpc: "2.0", id: 1, result: [] }));
  const logs = (filter) => post({ jsonrpc: "2.0", id: 1, method: "eth_getLogs", params: [filter] });
  const opts = { env, fetchImpl, limiter: roomy() };
  assert.equal(
    (await proxyRpc("sepolia", logs({ fromBlock: "earliest", toBlock: "latest" }), opts)).status,
    400,
  );
  assert.equal(
    (await proxyRpc("sepolia", logs({ fromBlock: "0x0", toBlock: "latest" }), opts)).status,
    400,
  );
  assert.equal((await proxyRpc("sepolia", logs({ fromBlock: "0x0" }), opts)).status, 400);
  const tooWide = { fromBlock: "0x0", toBlock: "0x" + (RPC_MAX_LOG_RANGE + 1n).toString(16) };
  assert.equal((await proxyRpc("sepolia", logs(tooWide), opts)).status, 400);
  assert.equal(
    (await proxyRpc("sepolia", logs({ fromBlock: "0x100", toBlock: "0x200" }), opts)).status,
    200,
  );
  assert.equal(
    (await proxyRpc("sepolia", logs({ blockHash: "0x" + "1".repeat(64) }), opts)).status,
    200,
  );
  assert.equal((await proxyRpc("sepolia", logs({ blockHash: "invalid" }), opts)).status, 400);
  assert.equal(
    (
      await proxyRpc(
        "sepolia",
        logs({ blockHash: "0x" + "1".repeat(64), fromBlock: "0x0", toBlock: "latest" }),
        opts,
      )
    ).status,
    400,
  );
});

test("rpc: forwards to Alchemy, falls back to Infura, never returns a key", async () => {
  const { calls, fetchImpl } = recordingFetch((url) =>
    url.includes("alchemy")
      ? json({ error: "down" }, 503)
      : json({ jsonrpc: "2.0", id: 1, result: url }),
  );
  const res = await proxyRpc(
    "sepolia",
    post({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
    {
      env,
      fetchImpl,
      limiter: roomy(),
    },
  );
  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /alchemy/);
  assert.match(calls[1].url, /infura/);
  await assertNoKey(res);
});

test("rpc: a null receipt is asked of the next provider", async () => {
  const { calls, fetchImpl } = recordingFetch((url) =>
    json({ jsonrpc: "2.0", id: 1, result: url.includes("alchemy") ? null : { status: "0x1" } }),
  );
  const res = await proxyRpc(
    "sepolia",
    post({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_getTransactionReceipt",
      params: ["0x" + "2".repeat(64)],
    }),
    { env, fetchImpl, limiter: roomy() },
  );
  assert.equal(calls.length, 2);
  assert.deepEqual((await res.json()).result, { status: "0x1" });
});

test("rpc: no provider key configured is 503 so the client falls back", async () => {
  const { calls, fetchImpl } = recordingFetch(() => json({}));
  const res = await proxyRpc(
    "sepolia",
    post({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
    {
      env: {},
      fetchImpl,
      limiter: roomy(),
    },
  );
  assert.equal(res.status, 503);
  assert.equal(calls.length, 0);
});

test("rpc: rate limit counts each call in a batch", async () => {
  const { fetchImpl } = recordingFetch(() => json([]));
  const limiter = createRateLimiter(3, 60_000);
  const batch = (n) =>
    Array.from({ length: n }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "eth_chainId" }));
  assert.equal(
    (await proxyRpc("sepolia", post(batch(3)), { env, fetchImpl, limiter })).status,
    200,
  );
  assert.equal(
    (await proxyRpc("sepolia", post(batch(1)), { env, fetchImpl, limiter })).status,
    429,
  );
});

test("no keyed provider URL or public Graph key variable is left in the web sources", () => {
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (["node_modules", ".next", "tests"].includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) {
        const text = fs.readFileSync(full, "utf8");
        if (
          /alchemy\.com\/v2\/[A-Za-z0-9]|infura\.io\/(ws\/)?v3\/[0-9a-f]|NEXT_PUBLIC_AUTH_TOKEN_GQL/.test(
            text,
          )
        ) {
          offenders.push(path.relative(root, full));
        }
      }
    }
  };
  walk(root);
  assert.deepEqual(offenders, []);
});
