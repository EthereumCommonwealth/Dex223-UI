// The wallet panel listed only what this browser recorded, so the same account looked unused in
// another browser (monday 13833083860). It now also reads the account's activity from the chain.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

const web = path.resolve(__dirname, "..");
const mod = { exports: {} };
new Function(
  "module",
  "exports",
  ts.transpileModule(fs.readFileSync(path.join(web, "functions/accountHistory.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText,
)(mod, mod.exports);
const { accountHistoryRows, mergeAccountHistory } = mod.exports;

const token = (symbol) => ({ id: `0x${symbol.toLowerCase()}`, symbol });
const [WETH, USDC, D223] = ["WETH", "USDC", "D223"].map(token);
const event = (hash, timestamp, token0, amount0, token1, amount1, extra = {}) => ({
  timestamp: String(timestamp),
  logIndex: "1",
  token0,
  token1,
  amount0,
  amount1,
  transaction: { id: hash, collects: [] },
  ...extra,
});
const none = { swaps: [], mints: [], burns: [] };
const only = (lists) => {
  const { rows } = accountHistoryRows({ ...none, ...lists });
  assert.equal(rows.length, 1);
  return rows[0];
};
const ends = (r) => [r.amount0, r.token0.symbol, r.amount1, r.token1.symbol];

test("a swap reads paid then received, in either pool direction", () => {
  assert.deepEqual(
    ends(only({ swaps: [event("0x1", 1, WETH, "4.837753895111468983", USDC, "-19101.153678")] })),
    ["4.837753895111468983", "WETH", "19101.153678", "USDC"],
  );
  assert.deepEqual(ends(only({ swaps: [event("0x1", 1, WETH, "-2", USDC, "4000")] })), [
    "4000",
    "USDC",
    "2",
    "WETH",
  ]);
  // Too small to show on one side: the other side still gives the direction.
  assert.deepEqual(ends(only({ swaps: [event("0x1", 1, WETH, "0", USDC, "-5")] })), [
    "0",
    "WETH",
    "5",
    "USDC",
  ]);
});

test("a route through several pools is one row without the token in between", () => {
  const row = only({
    swaps: [
      event("0x1", 1, WETH, "-2", D223, "900", { logIndex: "20" }),
      event("0x1", 1, USDC, "4000", D223, "-900", { logIndex: "9" }),
    ],
  });
  assert.deepEqual(ends(row), ["4000", "USDC", "2", "WETH"]);
});

test("a route split over two pools of the same pair is added up", () => {
  const row = only({
    swaps: [
      event("0x1", 1, WETH, "1.5", USDC, "-30"),
      event("0x1", 1, WETH, "0.5", USDC, "-10", { logIndex: "2" }),
    ],
  });
  assert.deepEqual(ends(row), ["2", "WETH", "40", "USDC"]);
});

test("adding, removing and collecting are told apart", () => {
  const collects = [
    { logIndex: "5", amount0: "7", amount1: "8", pool: { token0: WETH, token1: USDC } },
  ];
  const burn = (amount, a0, a1) =>
    event("0x1", 1, WETH, a0, USDC, a1, { amount, transaction: { id: "0x1", collects } });

  assert.equal(only({ mints: [event("0x1", 1, WETH, "1", USDC, "2")] }).kind, "add");

  const removed = only({ burns: [burn("123", "3", "4")] });
  assert.equal(removed.kind, "remove");
  assert.deepEqual(ends(removed), ["3", "WETH", "4", "USDC"]);

  // Collecting fees burns zero liquidity; the amounts are on the collect.
  const collected = only({ burns: [burn("0", "0", "0")] });
  assert.equal(collected.kind, "collect");
  assert.deepEqual(ends(collected), ["7", "WETH", "8", "USDC"]);

  // Removing part of a position does both.
  assert.equal(only({ burns: [burn("0", "0", "0"), burn("123", "3", "4")] }).kind, "remove");
});

test("rows are newest first, and older rows are held back when a list is cut off", () => {
  const swap = (n) => event(`0xs${n}`, n, WETH, "1", USDC, "-1");
  const mint = (n) => event(`0xm${n}`, n, WETH, "1", USDC, "1");

  const all = accountHistoryRows({ ...none, swaps: [swap(30), swap(10)], mints: [mint(20)] }, 3);
  assert.deepEqual(
    all.rows.map((r) => r.timestamp),
    [30, 20, 10],
  );
  assert.equal(all.truncated, false);

  // Swaps before 40 were not read, so the deposit at 5 would look like nothing happened between.
  const cut = accountHistoryRows(
    { ...none, swaps: [swap(60), swap(50), swap(40)], mints: [mint(45), mint(5)] },
    3,
  );
  assert.deepEqual(
    cut.rows.map((r) => r.timestamp),
    [60, 50, 45],
  );
  assert.equal(cut.truncated, true);

  // A page full of one single moment is still shown.
  assert.equal(
    accountHistoryRows({ ...none, swaps: [swap(9), swap(9), swap(9)] }, 3).rows.length,
    1,
  );
});

const chain = (hash, timestamp) => ({ hash, timestamp, from: "chain" });
const hashes = (rows) => rows.map((r) => r.hash);

test("another browser: nothing recorded, the account's history still shows", () => {
  assert.deepEqual(hashes(mergeAccountHistory([], [chain("0xb", 2), chain("0xa", 1)])), [
    "0xb",
    "0xa",
  ]);
});

test("a transaction in both lists shows once, as recorded, with the chain's outcome", () => {
  const rows = mergeAccountHistory(
    [{ hash: "0xAB", from: "browser", status: "pending" }],
    [chain("0xab", 7)],
    (r) => ({ ...r, status: "success" }),
  );
  assert.deepEqual(rows, [{ hash: "0xAB", from: "browser", status: "success", timestamp: 7 }]);
});

test("records keep their place in time", () => {
  const rows = mergeAccountHistory(
    [
      { hash: "0xpending", timestamp: 50 },
      { hash: "0xapprove" }, // undated, sent before 0xpending and after 0xswap
      { hash: "0xswap" },
      { hash: "0xoldest" }, // undated, older than everything dated
    ],
    [chain("0xelsewhere", 40), chain("0xswap", 30), chain("0xfirst", 10)],
  );
  assert.deepEqual(hashes(rows), [
    "0xpending",
    "0xelsewhere",
    "0xapprove",
    "0xswap",
    "0xoldest",
    "0xfirst",
  ]);
});

test("undated records with nothing to place them by stay on top, in order", () => {
  assert.deepEqual(
    hashes(mergeAccountHistory([{ hash: "0x2" }, { hash: "0x1" }], [chain("0xc", 9)])),
    ["0x2", "0x1", "0xc"],
  );
});

test("every language has the panel's strings", () => {
  const keys = Object.keys(
    JSON.parse(fs.readFileSync(path.join(web, "messages/en.json"), "utf8")).RecentTransactions,
  ).filter((k) => /^(history_|full_history|clear_browser|recorded_)/.test(k));
  assert.equal(keys.length, 9);
  for (const file of fs.readdirSync(path.join(web, "messages"))) {
    const strings = JSON.parse(
      fs.readFileSync(path.join(web, "messages", file), "utf8"),
    ).RecentTransactions;
    keys.forEach((k) => assert.ok(strings[k], `${file} ${k}`));
    ["history_scope", "history_unsupported"].forEach((k) =>
      assert.ok(strings[k].includes("{network}"), `${file} ${k}`),
    );
  }
});
