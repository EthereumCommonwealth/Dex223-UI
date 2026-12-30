const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");
const viem = require("viem");

const webRoot = path.resolve(__dirname, "..");

function load(relativePath, mocks = {}, cache = new Map()) {
  const filename = path.join(webRoot, relativePath);
  if (cache.has(filename)) return cache.get(filename).exports;

  const source = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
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
      if (Object.hasOwn(mocks, specifier)) return mocks[specifier];
      const local = resolveLocal(specifier);
      return local ? load(local, mocks, cache) : realRequire(specifier);
    },
    mod,
    mod.exports,
  );
  return mod.exports;
}

const { safeParseUnits } = load("functions/safeParseUnits.ts");
const { TOKEN_CONVERTER_ABI } = load("config/abis/tokenConverter.ts");
const { CONVERTER_ADDRESS } = load("sdk_bi/addresses.ts");
const { Standard } = load("sdk_bi/standard.ts");

function loadConvertSwapParams({ typedValue, tokenAStandard, decimals = 6 }) {
  const SEPOLIA = 11155111;
  const USER = "0x00000000000000000000000000000000000000aa";
  const ADDR0 = "0x00000000000000000000000000000000000000e1";
  const ADDR1 = "0x00000000000000000000000000000000000000e2";
  const wrapped = {
    address0: ADDR0,
    address1: ADDR1,
    decimals,
    symbol: "USDC",
    equals: (other) => (other.wrapped ?? other).address0 === ADDR0,
    sortsBefore: () => false,
  };
  const token = {
    isNative: false,
    isToken: true,
    decimals,
    symbol: "USDC",
    address0: ADDR0,
    address1: ADDR1,
    wrapped,
  };
  token.equals = (other) => other === token;

  const { useSwapParams } = load("app/[locale]/swap/hooks/useSwap.tsx", {
    react: { useMemo: (fn) => fn(), useCallback: (fn) => fn, useEffect: () => {} },
    wagmi: {
      useAccount: () => ({ address: USER }),
      usePublicClient: () => ({}),
      useWalletClient: () => ({ data: {} }),
    },
    "next-intl": { useTranslations: () => (k) => k },
    "@/app/[locale]/swap/hooks/useTrade": { useTrade: () => ({}) },
    "@/app/[locale]/swap/lib/readSwapReceipt": {},
    "@/app/[locale]/swap/stores/useSwapAmountsStore": {
      useSwapAmountsStore: () => ({ typedValue }),
    },
    "@/app/[locale]/swap/stores/useSwapGasSettingsStore": {},
    "@/app/[locale]/swap/stores/useSwapSettingsStore": {
      useSwapSettingsStore: () => ({ slippage: 0.5, deadline: 20 }),
    },
    "@/app/[locale]/swap/stores/useSwapStatusStore": {},
    "@/app/[locale]/swap/stores/useSwapTokensStore": {
      useSwapTokensStore: () => ({
        tokenA: token,
        tokenB: token,
        tokenAStandard,
        tokenBStandard: tokenAStandard === Standard.ERC20 ? Standard.ERC223 : Standard.ERC20,
      }),
    },
    "@/hooks/useCurrentChainId": { default: () => SEPOLIA, __esModule: true },
    "@/hooks/useTransactionDeadline": { default: () => 2_000_000_000n, __esModule: true },
    "@/hooks/useDeepEffect": { default: () => {}, __esModule: true },
    "@/hooks/useAllowance": { useStoreAllowance: () => ({ isAllowed: true }) },
    "@/other/toast": { default: () => {}, __esModule: true },
    "@/stores/useRecentTransactionsStore": {
      useRecentTransactionsStore: () => ({}),
      stringifyObject: (o) => o,
      RecentTransactionTitleTemplate: {},
    },
    "@/stores/useConfirmInWalletAlertStore": { useConfirmInWalletAlertStore: () => ({}) },
    "@/stores/usePoolsStore": { _usePoolsStore: () => ({}) },
    "@/shared/hooks/useGlobalFees": { useGlobalFees: () => ({}) },
    "@/stores/useTransactionSettingsStore": {
      useTransactionSettingsStore: () => ({ slippage: 0.5, deadline: 20 }),
    },
    "@/sdk_bi/utils/computePoolAddress": {
      useComputePoolAddressDex: () => ({ poolAddress: null }),
    },
  });

  return {
    swapParams: useSwapParams({ trade: null }).swapParams,
    ADDR0,
    ADDR1,
    converter: CONVERTER_ADDRESS[SEPOLIA],
  };
}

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

test("useSwapParams convertERC20 builds valid args with safeParseUnits for both ERC20 and ERC223", () => {
  const erc20 = loadConvertSwapParams({
    typedValue: "1.1234567",
    tokenAStandard: Standard.ERC20,
    decimals: 6,
  });
  assert.equal(erc20.swapParams.address, erc20.converter);
  assert.equal(erc20.swapParams.functionName, "convertERC20");
  assert.deepEqual(erc20.swapParams.args, [erc20.ADDR0, 1123456n]);

  const erc223 = loadConvertSwapParams({
    typedValue: "1.1234567",
    tokenAStandard: Standard.ERC223,
    decimals: 6,
  });
  assert.equal(erc223.swapParams.address, erc223.ADDR1);
  assert.equal(erc223.swapParams.functionName, "transfer");
  assert.equal(erc223.swapParams.args[0], erc223.converter);
  assert.equal(erc223.swapParams.args[1], 1123456n);
  const decoded = viem.decodeFunctionData({
    abi: TOKEN_CONVERTER_ABI,
    data: erc223.swapParams.args[2],
  });
  assert.equal(decoded.functionName, "convertERC20");
  assert.deepEqual(decoded.args, [erc223.ADDR0, 1123456n]);

  // Partial or comma input must not throw during render
  const partial = loadConvertSwapParams({
    typedValue: ".",
    tokenAStandard: Standard.ERC20,
    decimals: 6,
  });
  assert.deepEqual(partial.swapParams.args, [partial.ADDR0, 0n]);
});

test("useSwap and useTrade use safeParseUnits instead of raw parseUnits", () => {
  const swapSrc = fs.readFileSync(
    path.join(webRoot, "app/[locale]/swap/hooks/useSwap.tsx"),
    "utf8",
  );
  const tradeSrc = fs.readFileSync(
    path.join(webRoot, "app/[locale]/swap/hooks/useTrade.ts"),
    "utf8",
  );
  assert.match(swapSrc, /safeParseUnits/);
  assert.doesNotMatch(swapSrc, /\bparseUnits\(/);
  assert.match(tradeSrc, /safeParseUnits/);
  assert.doesNotMatch(tradeSrc, /\bparseUnits\(/);
});
