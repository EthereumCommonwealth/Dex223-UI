const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

const root = path.join(__dirname, "..");
const modules = new Map();
function load(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const mod = { exports: {} };
  modules.set(filename, mod);
  const external = createRequire(filename);
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  new Function("require", "module", "exports", outputText)(
    (name) => {
      if (!name.startsWith("@/") && !name.startsWith(".")) return external(name);
      const base = name.startsWith("@/")
        ? path.join(root, name.slice(2))
        : path.resolve(path.dirname(filename), name);
      return load(fs.existsSync(`${base}.ts`) ? `${base}.ts` : path.join(base, "index.ts"));
    },
    mod,
    mod.exports,
  );
  return mod.exports;
}
const { ethToWei } = load(path.join(root, "functions/ethToWei.ts"));

test("plain amounts convert to wei", () => {
  assert.equal(ethToWei(1), 10n ** 18n);
  assert.equal(ethToWei(0.0005), 5n * 10n ** 14n);
  assert.equal(ethToWei(1e-7), 10n ** 11n);
});

test("amounts toFixed would print in exponent notation don't throw (order 7 edit crash)", () => {
  assert.equal(ethToWei(3.368027886681676e27), undefined);
  assert.equal(ethToWei(1e21), undefined);
});

test("non-positive and non-finite amounts can't be compared", () => {
  for (const v of [0, -1, NaN, Infinity]) assert.equal(ethToWei(v), undefined);
});

const { tryParseTick, tryParseCurrencyAmount } = load(path.join(root, "functions/tryParseTick.ts"));
const { FeeAmount, TICK_SPACINGS } = load(path.join(root, "sdk_bi/constants.ts"));
const { Token } = load(path.join(root, "sdk_bi/entities/token.ts"));
const { nearestUsableTick } = load(path.join(root, "sdk_bi/utils/nearestUsableTick.ts"));
const { TickMath } = load(path.join(root, "sdk_bi/utils/tickMath.ts"));
function token(id, decimals) {
  const address = (v) => `0x${v.toString(16).padStart(40, "0")}`;
  return new Token(1, address(id), address(id + 1), decimals, `T${id}`, `Token ${id}`);
}
const weth = token(1, 18);
const quote = token(3, 18);

test("token amounts agree with ETH to wei and truncate at the token's own precision", () => {
  const six = token(5, 6);
  const whole = token(7, 0);
  assert.equal(tryParseCurrencyAmount("1,5", weth)?.quotient, ethToWei(1.5));
  assert.equal(tryParseCurrencyAmount("1,23456789", six)?.quotient, 1_234_567n);
  assert.equal(tryParseCurrencyAmount("10.12345", six)?.quotient, 10_123_450n);
  assert.equal(tryParseCurrencyAmount("42.99", whole)?.quotient, 42n);
  assert.equal(tryParseCurrencyAmount("42,99", whole)?.quotient, 42n);
  assert.equal(tryParseCurrencyAmount("0.99", whole), undefined);
});

test("zero is a valid lower price bound even though it is not a spendable ETH amount", () => {
  for (const fee of [FeeAmount.LOW, FeeAmount.MEDIUM, FeeAmount.HIGH]) {
    const minimum = nearestUsableTick(TickMath.MIN_TICK, TICK_SPACINGS[fee]);
    for (const value of ["0", "0.00000000"]) {
      assert.equal(tryParseTick(weth, quote, fee, value), minimum);
      assert.equal(tryParseTick(quote, weth, fee, value), minimum);
    }
  }
});

test("scaling a price beyond wei precision preserves parity and the minimum tick", () => {
  const fee = FeeAmount.MEDIUM;
  for (const digits of [23, 309]) {
    assert.equal(tryParseTick(weth, quote, fee, `1.${"0".repeat(digits)}`), 0);
  }
  assert.equal(
    tryParseTick(weth, quote, fee, `0.${"0".repeat(308)}1`),
    nearestUsableTick(TickMath.MIN_TICK, TICK_SPACINGS[fee]),
  );
});

test("empty and malformed price strings are not treated as zero", () => {
  for (const invalid of ["", ".", "abc", "-1", "1..2"]) {
    assert.equal(tryParseTick(weth, quote, FeeAmount.MEDIUM, invalid), undefined);
  }
});
