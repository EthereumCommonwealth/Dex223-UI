const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const root = path.join(__dirname, "..");
const src = fs.readFileSync(path.join(root, "functions/tryParseTick.ts"), "utf8");

test("tryParsePrice uses exact BigInt exponentiation (10n ** BigInt(...)) instead of float 10 ** n", () => {
  assert.doesNotMatch(src, /BigInt\(\s*10\s*\*\*/);
  assert.match(src, /10n\s*\*\*\s*BigInt\(decimals\)/);
  assert.match(src, /10n\s*\*\*\s*BigInt\(baseToken\.decimals\)/);
  assert.match(src, /10n\s*\*\*\s*BigInt\(quoteToken\.decimals\)/);

  // Proof that IEEE-754 float 10 ** 23 corrupts BigInt while 10n ** 23n is exact
  assert.notEqual(BigInt(10 ** 23), 10n ** 23n);
  assert.equal(10n ** 23n, 100000000000000000000000n);
  assert.throws(() => BigInt(10 ** 309), RangeError);
  assert.doesNotThrow(() => 10n ** 309n);
});

test("tryParsePrice rejects zero price strings instead of collapsing to MIN_TICK", () => {
  assert.match(src, /if\s*\(\s*withoutDecimals\s*===\s*0n\s*\)\s*\{\s*return\s+undefined;/);
});

test("truncateValue normalizes comma decimals and strips trailing dot for 0-decimal tokens", () => {
  const fnMatch = src.match(/function truncateValue\([\s\S]*?\n\}/);
  assert.ok(fnMatch, "truncateValue definition found");
  const jsFn = fnMatch[0]
    .replace(/function truncateValue\(value:\s*string,\s*decimals:\s*number\):\s*string/, "function truncateValue(value, decimals)");
  const truncateValue = new Function(`${jsFn}; return truncateValue;`)();

  assert.equal(truncateValue("1,5", 18), "1.5");
  assert.equal(truncateValue("1,23456789", 6), "1.234567");
  assert.equal(truncateValue("42.99", 0), "42");
  assert.equal(truncateValue("10.12345", 4), "10.1234");
  assert.equal(truncateValue("10", 6), "10");
});
