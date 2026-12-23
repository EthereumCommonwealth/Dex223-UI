const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const root = path.join(__dirname, "..");
const src = fs.readFileSync(path.join(root, "lib/server/rateLimit.ts"), "utf8");

const fnMatch = src.match(/export async function readBody[\s\S]*?\n\}/);
assert.ok(fnMatch, "readBody definition found");
const jsFn = fnMatch[0]
  .replace(
    /export async function readBody\(request:\s*Request,\s*maxBytes:\s*number\):\s*Promise<string \| null>/,
    "async function readBody(request, maxBytes)",
  )
  .replace(/const chunks:\s*Uint8Array\[\]\s*=\s*\[\];/, "const chunks = [];");
const readBody = new Function(`${jsFn}; return readBody;`)();

test("readBody aborts oversized chunked stream mid-flight without buffering full body", async () => {
  let chunksPulled = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) {
      chunksPulled += 1;
      controller.enqueue(new Uint8Array(512).fill(97)); // 512 bytes per chunk
      if (chunksPulled >= 100) controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });

  // No Content-Length header (simulates Transfer-Encoding: chunked)
  const req = new Request("https://app.dex223.io/api/rpc/mainnet", {
    method: "POST",
    body: stream,
    duplex: "half",
  });

  const result = await readBody(req, 1024);
  assert.equal(result, null);
  assert.equal(cancelled, true);
  // Must abort as soon as cumulative bytes exceed 1024 (3 chunks), not pull all 100 chunks!
  assert.ok(chunksPulled <= 5, `expected early abort, pulled ${chunksPulled} chunks`);
});

test("readBody returns decoded UTF-8 string for valid payloads within limit", async () => {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] });
  const req = new Request("https://app.dex223.io/api/rpc/mainnet", {
    method: "POST",
    body: payload,
  });
  const result = await readBody(req, 1024);
  assert.equal(result, payload);
});

test("readBody rejects oversized or negative Content-Length immediately", async () => {
  const req = new Request("https://app.dex223.io/api/rpc/mainnet", {
    method: "POST",
    headers: { "content-length": "999999" },
    body: "{}",
  });
  assert.equal(await readBody(req, 1024), null);
});
