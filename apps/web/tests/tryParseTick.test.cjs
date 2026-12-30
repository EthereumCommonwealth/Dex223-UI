const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

const webRoot = path.resolve(__dirname, "..");

function load(relativePath, cache = new Map()) {
  const filename = path.join(webRoot, relativePath);
  if (cache.has(filename)) return cache.get(filename).exports;

  const source = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;

  const mod = { exports: {} };
  cache.set(filename, mod);
  const realRequire = createRequire(filename);

  const resolveLocal = (specifier) => {
    const base = specifier.startsWith("@/")
      ? path.join(webRoot, specifier.slice(2))
      : specifier.startsWith(".")
        ? path.resolve(path.dirname(filename), specifier)
        : null;
    if (!base) return null;
    for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), base]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return path.relative(webRoot, candidate);
      }
    }
    return null;
  };

  new Function("require", "module", "exports", source)(
    (specifier) => {
      const local = resolveLocal(specifier);
      return local ? load(local, cache) : realRequire(specifier);
    },
    mod,
    mod.exports,
  );
  return mod.exports;
}

const cache = new Map();
const { tryParseTick, tryParseCurrencyAmount } = load("functions/tryParseTick.ts", cache);
const { FeeAmount, TICK_SPACINGS } = load("sdk_bi/constants.ts", cache);
const { Token } = load("sdk_bi/entities/token.ts", cache);
const { nearestUsableTick } = load("sdk_bi/utils/nearestUsableTick.ts", cache);
const { TickMath } = load("sdk_bi/utils/tickMath.ts", cache);

const tokenA = new Token(
  1,
  "0x0000000000000000000000000000000000000001",
  "0x0000000000000000000000000000000000000002",
  18,
  "TKNA",
  "Token A",
);
const tokenB = new Token(
  1,
  "0x0000000000000000000000000000000000000003",
  "0x0000000000000000000000000000000000000004",
  18,
  "TKNB",
  "Token B",
);
const token6 = new Token(
  1,
  "0x0000000000000000000000000000000000000005",
  "0x0000000000000000000000000000000000000006",
  6,
  "USDC",
  "USD Coin",
);
const token0 = new Token(
  1,
  "0x0000000000000000000000000000000000000007",
  "0x0000000000000000000000000000000000000008",
  0,
  "ZERO",
  "Zero Decimals",
);

test("tryParseTick maps zero and 0.00000000 to the minimum usable tick", () => {
  for (const feeAmount of [FeeAmount.LOW, FeeAmount.MEDIUM, FeeAmount.HIGH]) {
    const expectedMinTick = nearestUsableTick(TickMath.MIN_TICK, TICK_SPACINGS[feeAmount]);
    assert.equal(tryParseTick(tokenA, tokenB, feeAmount, "0"), expectedMinTick);
    assert.equal(tryParseTick(tokenA, tokenB, feeAmount, "0.00000000"), expectedMinTick);
    assert.equal(tryParseTick(tokenB, tokenA, feeAmount, "0"), expectedMinTick);
    assert.equal(tryParseTick(tokenB, tokenA, feeAmount, "0.00000000"), expectedMinTick);
  }
});

test("tryParseTick uses exact BigInt powers for high-decimal prices without precision loss or RangeError", () => {
  const src = fs.readFileSync(path.join(webRoot, "functions/tryParseTick.ts"), "utf8");
  assert.doesNotMatch(src, /BigInt\(\s*10\s*\*\*/);

  // Proof that IEEE-754 float 10 ** 23 corrupts BigInt and 10 ** 309 throws RangeError
  assert.notEqual(BigInt(10 ** 23), 10n ** 23n);
  assert.throws(() => BigInt(10 ** 309), RangeError);

  // Exact price 1 with 23 and 309 fractional digits must map cleanly to tick 0 without throwing
  assert.equal(tryParseTick(tokenA, tokenB, FeeAmount.MEDIUM, `1.${"0".repeat(23)}`), 0);
  assert.equal(tryParseTick(tokenA, tokenB, FeeAmount.MEDIUM, `1.${"0".repeat(309)}`), 0);

  // Extremely small non-zero price with 309 fractional digits must not throw and clamps to MIN_TICK
  const minMediumTick = nearestUsableTick(TickMath.MIN_TICK, TICK_SPACINGS[FeeAmount.MEDIUM]);
  assert.equal(
    tryParseTick(tokenA, tokenB, FeeAmount.MEDIUM, `0.${"0".repeat(308)}1`),
    minMediumTick,
  );
});

test("tryParseTick returns undefined for empty or non-numeric price strings", () => {
  for (const invalid of ["", ".", "abc", "-1", "1..2"]) {
    assert.equal(tryParseTick(tokenA, tokenB, FeeAmount.MEDIUM, invalid), undefined);
  }
});

test("tryParseCurrencyAmount normalizes comma decimals and strips trailing dot for 0-decimal tokens", () => {
  assert.equal(tryParseCurrencyAmount("1,5", tokenA)?.quotient, 1_500_000_000_000_000_000n);
  assert.equal(tryParseCurrencyAmount("1,23456789", token6)?.quotient, 1_234_567n);
  assert.equal(tryParseCurrencyAmount("42.99", token0)?.quotient, 42n);
  assert.equal(tryParseCurrencyAmount("42,99", token0)?.quotient, 42n);
  assert.equal(tryParseCurrencyAmount("0.99", token0), undefined);
  assert.equal(tryParseCurrencyAmount("10.12345", token6)?.quotient, 10_123_450n);
});
