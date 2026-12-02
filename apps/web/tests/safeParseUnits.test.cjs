const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const root = path.join(__dirname, "..");
const src = fs.readFileSync(path.join(root, "functions/safeParseUnits.ts"), "utf8");

const jsBody = src
  .replace(/export function safeParseUnits\(value:\s*string \| undefined,\s*decimals:\s*number\):\s*bigint/, "function safeParseUnits(value, decimals)");
const safeParseUnits = new Function(`${jsBody}\nreturn safeParseUnits;`)();

test("truncates excess fractional digits instead of rounding up (6-decimal USDC/USDT safety)", () => {
  // viem's parseUnits("1.1234567", 6) rounds UP to 1123457n; safeParseUnits truncates to 1123456n
  assert.equal(safeParseUnits("1.1234567", 6), 1123456n);
  assert.equal(safeParseUnits("0.9999999", 6), 999999n);
  assert.equal(safeParseUnits("100.0000009", 6), 100000000n);
});

test("handles normal 18-decimal, 6-decimal, 0-decimal, and comma inputs", () => {
  assert.equal(safeParseUnits("1", 18), 10n ** 18n);
  assert.equal(safeParseUnits("0.5", 18), 5n * 10n ** 17n);
  assert.equal(safeParseUnits(".25", 6), 250000n);
  assert.equal(safeParseUnits("1,5", 6), 1500000n);
  assert.equal(safeParseUnits("42.99", 0), 42n);
});

test("returns 0n without throwing on partial, empty, negative, or malformed inputs", () => {
  for (const bad of [undefined, "", " ", ".", ",", "1..2", "-1", "1e-7", "abc", "1."]) {
    assert.equal(safeParseUnits(bad, 18), 0n, `expected 0n for ${JSON.stringify(bad)}`);
  }
});

test("useSwap and useTrade use safeParseUnits instead of raw parseUnits", () => {
  const swapSrc = fs.readFileSync(path.join(root, "app/[locale]/swap/hooks/useSwap.tsx"), "utf8");
  const tradeSrc = fs.readFileSync(path.join(root, "app/[locale]/swap/hooks/useTrade.ts"), "utf8");
  assert.match(swapSrc, /safeParseUnits/);
  assert.doesNotMatch(swapSrc, /\bparseUnits\(/);
  assert.match(tradeSrc, /safeParseUnits/);
  assert.doesNotMatch(tradeSrc, /\bparseUnits\(/);
});
