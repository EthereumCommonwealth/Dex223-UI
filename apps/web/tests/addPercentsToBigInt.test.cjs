const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const { test } = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const ts = require("typescript");
const { formatGwei } = require("viem");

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
      if (Object.hasOwn(mocks, specifier)) {
        const value = mocks[specifier];
        return Object.hasOwn(value, "default") ? { __esModule: true, ...value } : value;
      }
      const local = resolveLocal(specifier);
      return local ? load(local, mocks, cache) : realRequire(specifier);
    },
    mod,
    mod.exports,
  );
  return mod.exports;
}

const GasFeeModel = { EIP1559: 0, LEGACY: 1 };
const RecentTransactionStatus = { PENDING: 0, SUCCESS: 1, ERROR: 2 };
const GasOption = { CHEAP: 0, FAST: 1, CUSTOM: 2 };

const { addPercentsToBigInt, add10PercentsToBigInt } = load("functions/addPercentsToBigInt.ts", {
  "@/config/constants/baseFeeMultipliers": { SCALING_FACTOR: 100n },
});

const validationModule = load("components/gas-settings/hooks/useRepriceGasValidation.ts", {
  react: { useMemo: (fn) => fn() },
  "@/config/constants/baseFeeMultipliers": { SCALING_FACTOR: 100n },
  "@/shared/hooks/useGlobalFees": {
    useGlobalFees: () => ({
      baseFee: 1_000_000_000n,
      priorityFee: 1_000_000_000n,
      gasPrice: 1_000_000_000n,
    }),
  },
  "@/stores/useRecentTransactionsStore": { GasFeeModel },
});
const { default: useRepriceGasValidation, safeParseGwei } = validationModule;

function createDialogHarness({ transaction, customValues, replacement = "reprice" }) {
  const captured = {
    eip1559Props: null,
    legacyProps: null,
    radioButtons: [],
    buttons: [],
    writes: [],
    sends: [],
    onSubmit: null,
    initialValues: null,
  };

  const mocks = {
    react: React,
    "next-intl": { useTranslations: () => (key) => key },
    wagmi: {
      useAccount: () => ({ address: "0x1111111111111111111111111111111111111111" }),
      useWalletClient: () => ({
        data: {
          writeContract: async (params) => {
            captured.writes.push(params);
            return "0x" + "a".repeat(64);
          },
          sendTransaction: async (params) => {
            captured.sends.push(params);
            return "0x" + "b".repeat(64);
          },
        },
      }),
    },
    formik: {
      useFormik: (config) => {
        captured.initialValues = config.initialValues;
        captured.onSubmit = config.onSubmit;
        return {
          values: { ...config.initialValues, ...customValues },
          touched: {},
          handleChange: () => {},
          handleBlur: () => {},
          setFieldValue: () => {},
          handleSubmit: () => {},
          handleReset: () => {},
        };
      },
    },
    "@/components/atoms/DialogHeader": { default: () => null },
    "@/components/atoms/DrawerDialog": {
      default: ({ children }) => React.createElement("div", null, children),
    },
    "@/components/buttons/Button": {
      ButtonColor: { LIGHT_GREEN: "LIGHT_GREEN" },
      default: (props) => {
        captured.buttons.push(props);
        return React.createElement("button", { disabled: props.disabled }, props.children);
      },
    },
    "@/components/common/RecentTransaction": { default: () => null },
    "@/components/dialogs/stores/useTransactionSpeedUpDialogStore": {
      useTransactionSpeedUpDialogStore: () => ({
        transaction,
        isOpen: true,
        handleClose: () => {},
        replacement,
      }),
    },
    "@/components/gas-settings/EIP1559Fields": {
      default: (props) => {
        captured.eip1559Props = props;
        return null;
      },
    },
    "@/components/gas-settings/LegacyField": {
      default: (props) => {
        captured.legacyProps = props;
        return null;
      },
    },
    "@/components/gas-settings/GasOptionRadioButton": {
      default: (props) => {
        captured.radioButtons.push(props);
        return React.createElement("div", null, props.gasPriceGWEI, props.customContent);
      },
    },
    "@/config/constants/baseFeeMultipliers": {
      SCALING_FACTOR: 100n,
      baseFeeMultipliers: { 1: { [GasOption.CHEAP]: 120n, [GasOption.FAST]: 200n } },
    },
    "@/functions/formatFloat": { formatFloat: (v) => String(v) },
    "@/hooks/useCurrentChainId": { default: () => 1 },
    "@/hooks/useNativeCurrency": { useNativeCurrency: () => ({ symbol: "ETH" }) },
    "@/hooks/useUSDPrice": { useUSDPrice: () => ({ price: 2000 }) },
    "@/other/toast": { default: () => {} },
    "@/sdk_bi/entities/weth9": { wrappedTokens: { 1: { address0: "0x2" } } },
    "@/shared/hooks/useGlobalFees": {
      useGlobalFees: () => ({
        baseFee: 1_000_000_000n,
        priorityFee: 1_000_000_000n,
        gasPrice: 1_000_000_000n,
      }),
    },
    "@/stores/factories/createGasPriceStore": { GasOption },
    "@/stores/useConfirmInWalletAlertStore": {
      useConfirmInWalletAlertStore: () => ({
        openConfirmInWalletAlert: () => {},
        closeConfirmInWalletAlert: () => {},
      }),
    },
    "@/stores/useRecentTransactionsStore": {
      GasFeeModel,
      RecentTransactionStatus,
      stringifyObject: (v) => v,
      useRecentTransactionsStore: () => ({
        transactions: {},
        updateTransactionGasSettings: () => {},
        updateTransactionHash: () => {},
      }),
    },
  };

  const { default: TransactionSpeedUpDialog, SpeedUpOption } = load(
    "components/dialogs/TransactionSpeedUpDialog.tsx",
    mocks,
  );

  const html = renderToStaticMarkup(React.createElement(TransactionSpeedUpDialog));
  return { html, captured, SpeedUpOption };
}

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

test("exact multiples of 10, zero, and non-integer percent behave safely", () => {
  assert.equal(add10PercentsToBigInt(0n), 0n);
  assert.equal(add10PercentsToBigInt(100n), 110n);
  assert.equal(add10PercentsToBigInt("1000000000"), 1_100_000_000n);
  assert.doesNotThrow(() => addPercentsToBigInt(1000n, 10.4));
  assert.equal(addPercentsToBigInt(1000n, 10.4), 1100n);
});

test("safeParseGwei parses valid decimal/comma strings and rejects empty or malformed input", () => {
  assert.equal(safeParseGwei("1.5"), 1_500_000_000n);
  assert.equal(safeParseGwei("1,5"), 1_500_000_000n);
  assert.equal(safeParseGwei(".5"), 500_000_000n);
  assert.equal(safeParseGwei(",5"), 500_000_000n);
  assert.equal(safeParseGwei("1."), 1_000_000_000n);
  assert.equal(safeParseGwei("0"), 0n);
  assert.equal(safeParseGwei("1.100000006"), 1_100_000_006n);

  for (const invalid of ["", "   ", ".", ",", "1,,5", "1..2", "-1", "abc", "1e5"]) {
    assert.equal(
      safeParseGwei(invalid),
      undefined,
      `expected undefined for ${JSON.stringify(invalid)}`,
    );
  }
});

test("useRepriceGasValidation treats empty string, '.', and malformed inputs as errors", () => {
  const eip1559Tx = {
    gas: {
      model: GasFeeModel.EIP1559,
      maxFeePerGas: "1000000005",
      maxPriorityFeePerGas: "1000000005",
    },
  };
  const legacyTx = {
    gas: {
      model: GasFeeModel.LEGACY,
      gasPrice: "1000000005",
    },
  };

  for (const invalid of ["", ".", ",", "abc", "-1"]) {
    const eipRes = useRepriceGasValidation({
      transaction: eip1559Tx,
      maxFeePerGas: invalid,
      maxPriorityFeePerGas: invalid,
      gasPrice: "",
    });
    assert.ok(
      eipRes.maxFeePerGasError,
      `expected maxFeePerGasError for ${JSON.stringify(invalid)}`,
    );
    assert.ok(
      eipRes.maxPriorityFeePerGasError,
      `expected maxPriorityFeePerGasError for ${JSON.stringify(invalid)}`,
    );

    const legacyRes = useRepriceGasValidation({
      transaction: legacyTx,
      maxFeePerGas: "",
      maxPriorityFeePerGas: "",
      gasPrice: invalid,
    });
    assert.ok(
      legacyRes.legacyGasPriceError,
      `expected legacyGasPriceError for ${JSON.stringify(invalid)}`,
    );
  }

  // Floored +10% (1.100000005) is rejected; rounded-up +10% (1.100000006) is accepted
  const floored = useRepriceGasValidation({
    transaction: eip1559Tx,
    maxFeePerGas: "1.100000005",
    maxPriorityFeePerGas: "1.100000005",
    gasPrice: "",
  });
  assert.ok(floored.maxFeePerGasError);
  assert.ok(floored.maxPriorityFeePerGasError);

  const roundedUp = useRepriceGasValidation({
    transaction: eip1559Tx,
    maxFeePerGas: "1.100000006",
    maxPriorityFeePerGas: "1.100000006",
    gasPrice: "",
  });
  assert.equal(roundedUp.maxFeePerGasError, undefined);
  assert.equal(roundedUp.maxPriorityFeePerGasError, undefined);
});

test("TransactionSpeedUpDialog Min. required uses rounded-up +10% so Apply stays enabled", () => {
  const tx = {
    id: "tx-1",
    nonce: 7,
    status: RecentTransactionStatus.PENDING,
    params: { address: "0x3", abi: [], functionName: "swap" },
    gas: {
      model: GasFeeModel.EIP1559,
      gas: "21000",
      maxFeePerGas: "1000000005",
      maxPriorityFeePerGas: "1000000005",
    },
  };

  const first = createDialogHarness({
    transaction: tx,
    customValues: { speedUpOption: 3 }, // SpeedUpOption.CUSTOM
  });

  // Min. required must use add10PercentsToBigInt (1_100_000_006n), not floored 1_100_000_005n
  assert.equal(first.captured.eip1559Props.currentMaxFeePerGas, 1_100_000_006n);
  assert.equal(first.captured.eip1559Props.currentMaxPriorityFeePerGas, 1_100_000_006n);

  // Clicking "Min. required" fills formatGwei(currentMaxFeePerGas) and must pass validation with Apply enabled
  const minMaxFeeStr = formatGwei(first.captured.eip1559Props.currentMaxFeePerGas);
  const minPriorityStr = formatGwei(first.captured.eip1559Props.currentMaxPriorityFeePerGas);
  const afterClick = createDialogHarness({
    transaction: tx,
    customValues: {
      speedUpOption: first.SpeedUpOption.CUSTOM,
      maxFeePerGas: minMaxFeeStr,
      maxPriorityFeePerGas: minPriorityStr,
    },
  });
  assert.equal(afterClick.captured.eip1559Props.maxFeePerGasError, undefined);
  assert.equal(afterClick.captured.eip1559Props.maxPriorityFeePerGasError, undefined);
  const applyButton = afterClick.captured.buttons.find((b) => b.type === "submit");
  assert.equal(applyButton.disabled, false);
});

test("TransactionSpeedUpDialog disables Apply and does not throw on empty or '.' custom input", async () => {
  const eip1559Tx = {
    id: "tx-2",
    nonce: 7,
    status: RecentTransactionStatus.PENDING,
    params: { address: "0x3", abi: [], functionName: "swap" },
    gas: {
      model: GasFeeModel.EIP1559,
      gas: "21000",
      maxFeePerGas: "1000000000",
      maxPriorityFeePerGas: "1000000000",
    },
  };
  const legacyTx = {
    id: "tx-3",
    nonce: 8,
    status: RecentTransactionStatus.PENDING,
    params: { address: "0x3", abi: [], functionName: "swap" },
    gas: {
      model: GasFeeModel.LEGACY,
      gas: "21000",
      gasPrice: "1000000000",
    },
  };

  for (const invalid of ["", "."]) {
    const eip = createDialogHarness({
      transaction: eip1559Tx,
      customValues: {
        speedUpOption: 3,
        maxFeePerGas: invalid,
        maxPriorityFeePerGas: invalid,
      },
    });
    assert.ok(eip.captured.eip1559Props.maxFeePerGasError);
    assert.ok(eip.captured.eip1559Props.maxPriorityFeePerGasError);
    assert.equal(eip.captured.buttons.find((b) => b.type === "submit").disabled, true);
    await eip.captured.onSubmit(
      {
        speedUpOption: eip.SpeedUpOption.CUSTOM,
        maxFeePerGas: invalid,
        maxPriorityFeePerGas: invalid,
        gasPrice: "",
      },
      {},
    );
    assert.equal(eip.captured.writes.length, 0);

    const legacy = createDialogHarness({
      transaction: legacyTx,
      customValues: {
        speedUpOption: 3,
        gasPrice: invalid,
      },
    });
    assert.ok(legacy.captured.legacyProps.legacyGasPriceError);
    assert.equal(legacy.captured.buttons.find((b) => b.type === "submit").disabled, true);
    await legacy.captured.onSubmit(
      {
        speedUpOption: legacy.SpeedUpOption.CUSTOM,
        maxFeePerGas: "",
        maxPriorityFeePerGas: "",
        gasPrice: invalid,
      },
      {},
    );
    assert.equal(legacy.captured.writes.length, 0);
  }
});

test("TransactionSpeedUpDialog handles comma decimal '1,5' without crashing during render or submit", async () => {
  const eip1559Tx = {
    id: "tx-4",
    nonce: 9,
    status: RecentTransactionStatus.PENDING,
    params: { address: "0x3", abi: [], functionName: "swap" },
    gas: {
      model: GasFeeModel.EIP1559,
      gas: "21000",
      maxFeePerGas: "1000000000",
      maxPriorityFeePerGas: "1000000000",
    },
  };
  const legacyTx = {
    id: "tx-5",
    nonce: 10,
    status: RecentTransactionStatus.PENDING,
    params: { address: "0x3", abi: [], functionName: "swap" },
    gas: {
      model: GasFeeModel.LEGACY,
      gas: "21000",
      gasPrice: "1000000000",
    },
  };

  const eip = createDialogHarness({
    transaction: eip1559Tx,
    customValues: {
      speedUpOption: 3,
      maxFeePerGas: "1,5",
      maxPriorityFeePerGas: "1,5",
    },
  });
  const eipCustomRadio = eip.captured.radioButtons.find((r) => r.title === "Custom");
  assert.equal(eipCustomRadio.gasPriceGWEI, "1.5 GWEI");
  assert.equal(eip.captured.eip1559Props.maxFeePerGasError, undefined);
  assert.equal(eip.captured.buttons.find((b) => b.type === "submit").disabled, false);

  await eip.captured.onSubmit(
    {
      speedUpOption: eip.SpeedUpOption.CUSTOM,
      maxFeePerGas: "1,5",
      maxPriorityFeePerGas: "1,5",
      gasPrice: "",
    },
    {},
  );
  assert.equal(eip.captured.writes.length, 1);
  assert.equal(eip.captured.writes[0].maxFeePerGas, 1_500_000_000n);
  assert.equal(eip.captured.writes[0].maxPriorityFeePerGas, 1_500_000_000n);

  const legacy = createDialogHarness({
    transaction: legacyTx,
    customValues: {
      speedUpOption: 3,
      gasPrice: "1,5",
    },
  });
  const legacyCustomRadio = legacy.captured.radioButtons.find((r) => r.title === "Custom");
  assert.equal(legacyCustomRadio.gasPriceGWEI, "1.5 GWEI");
  assert.equal(legacy.captured.legacyProps.legacyGasPriceError, undefined);
  assert.equal(legacy.captured.buttons.find((b) => b.type === "submit").disabled, false);

  await legacy.captured.onSubmit(
    {
      speedUpOption: legacy.SpeedUpOption.CUSTOM,
      maxFeePerGas: "",
      maxPriorityFeePerGas: "",
      gasPrice: "1,5",
    },
    {},
  );
  assert.equal(legacy.captured.writes.length, 1);
  assert.equal(legacy.captured.writes[0].gasPrice, 1_500_000_000n);
});
