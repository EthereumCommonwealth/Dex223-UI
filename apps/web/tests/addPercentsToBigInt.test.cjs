const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const root = path.join(__dirname, "..");
const src = fs.readFileSync(path.join(root, "functions/addPercentsToBigInt.ts"), "utf8");

// Load addPercentsToBigInt & add10PercentsToBigInt directly with SCALING_FACTOR = 100n
const jsBody = src
  .replace(/^import .*?;\n/gm, "")
  .replace(/export function /g, "function ")
  .replace(/\(value:\s*string \| bigint,\s*percent:\s*number\):\s*bigint/g, "(value, percent)")
  .replace(/\(value:\s*string \| bigint\)/g, "(value)");

const { addPercentsToBigInt, add10PercentsToBigInt } = new Function(
  "SCALING_FACTOR",
  `${jsBody}\nreturn { addPercentsToBigInt, add10PercentsToBigInt };`,
)(100n);

test("add10PercentsToBigInt rounds UP so replacement gas strictly satisfies >= +10%", () => {
  for (const v of [1n, 5n, 9n, 15n, 99n, 105n, 1_000_000_005n, 33_333_333_333n]) {
    const bumped = add10PercentsToBigInt(v);
    assert.ok(
      bumped * 100n >= v * 110n,
      `expected ${bumped} >= ceil(${v} * 1.10) for replacement tx`,
    );
    assert.ok(bumped > v, `expected strict increase for ${v}, got ${bumped}`);
  }
  assert.equal(add10PercentsToBigInt(5n), 6n);
  assert.equal(add10PercentsToBigInt(15n), 17n);
  assert.equal(add10PercentsToBigInt(1_000_000_005n), 1_100_000_006n);
});

test("exact multiples of 10 and zero remain exact", () => {
  assert.equal(add10PercentsToBigInt(0n), 0n);
  assert.equal(add10PercentsToBigInt(100n), 110n);
  assert.equal(add10PercentsToBigInt("1000000000"), 1_100_000_000n);
});

test("non-integer percent does not throw RangeError in BigInt()", () => {
  assert.doesNotThrow(() => addPercentsToBigInt(1000n, 10.4));
  assert.equal(addPercentsToBigInt(1000n, 10.4), 1100n);
});

test("useRepriceGasValidation guards parseGwei against partial/empty decimal inputs", () => {
  const hookSrc = fs.readFileSync(
    path.join(root, "components/gas-settings/hooks/useRepriceGasValidation.ts"),
    "utf8",
  );
  assert.match(hookSrc, /function safeParseGwei/);
  assert.doesNotMatch(hookSrc, /parseGwei\(values\./);
});
