const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");
const viem = require("viem");

const margin = path.join(__dirname, "../app/[locale]/margin-trading");
const { outputText } = ts.transpileModule(
  fs.readFileSync(path.join(margin, "helpers/positionErc223.ts"), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } },
);
const mod = { exports: {} };
// Stands in for functions/marginRevert, which marginRevert.test.cjs covers.
const getMarginRevertCode = (error) => /\bMM\d+\b/.exec(error.message)?.[0];
new Function("require", "module", "exports", outputText)(
  (id) => (id === "viem" ? viem : { getMarginRevertCode }),
  mod,
  mod.exports,
);
const { isClosingFeeBlocked, toAssetAmounts } = mod.exports;

// An EIP-7702 owner unless said otherwise.
const pickAutoWithdraw = (withdrawing, keeping, ownerCanSwitchBack = true) =>
  mod.exports.pickAutoWithdraw(withdrawing, keeping, ownerCanSwitchBack);

const token = (n) => ({ wrapped: { address0: `0xA${n}`, address1: `0xB${n}` } });
// Errors as viem builds them from an RPC node's answer.
const failed = (cause) => ({
  status: "error",
  error: viem.getContractError(cause, { abi: [], args: [], functionName: "positionClose" }),
});
const revert = (message, code = 3, data = "0x") =>
  failed(Object.assign(new viem.BaseError(message), { code, data, details: message }));
const offline = failed(new viem.HttpRequestError({ url: "https://rpc.example" }));
const pending = { status: "pending", error: null };
const success = { status: "success", error: null };

test("the assets are sent with the close when that works", () => {
  assert.equal(pickAutoWithdraw(success, pending), true);
});

test("a wallet that can't receive them closes and leaves the assets in the contract", () => {
  assert.equal(pickAutoWithdraw(revert("execution reverted"), success), false);
});

test("nothing is chosen until both answers it needs are in", () => {
  assert.equal(pickAutoWithdraw(pending, pending), undefined);
  assert.equal(pickAutoWithdraw(revert("execution reverted"), pending), undefined);
});

test("a margin code, a failed request or a close that fails both ways keeps the normal close", () => {
  assert.equal(pickAutoWithdraw(revert("execution reverted: MM30"), success), true);
  assert.equal(pickAutoWithdraw(offline, success), true);
  assert.equal(pickAutoWithdraw(revert("execution reverted"), revert("execution reverted")), true);
});

test("a failed second request does not go back to the close that is known to fail", () => {
  assert.equal(pickAutoWithdraw(revert("execution reverted"), offline), false);
  assert.equal(
    pickAutoWithdraw(revert("execution reverted"), revert("execution reverted: MM31")),
    false,
  );
});

test("a wallet that refuses the token with its own reason counts as not receiving it", () => {
  const reason = viem.encodeErrorResult({
    abi: viem.parseAbi(["error Error(string)"]),
    args: ["not supported"],
  });
  assert.equal(pickAutoWithdraw(revert("not supported", 3, reason), success), false);
  assert.equal(pickAutoWithdraw(revert("custom", 3, "0x12345678"), success), false);
});

test("an RPC node's internal error is not taken for a revert", () => {
  assert.equal(pickAutoWithdraw(revert("internal error", -32603), success), true);
});

test("a contract wallet that can never receive them does not leave its assets behind", () => {
  assert.equal(pickAutoWithdraw(revert("execution reverted"), success, false), true);
});

test("nothing is chosen while the owner's account type is unknown", () => {
  const { pickAutoWithdraw: pick } = mod.exports;
  assert.equal(pick(revert("execution reverted"), success, undefined), undefined);
  assert.equal(pick(success, pending, undefined), true);
});

test("an ERC-223 liquidation fee blocks a closer that can't receive it", () => {
  const order = (address) => ({
    liquidationRewardAsset: token(2),
    liquidationRewardAddress: address,
  });
  assert.equal(isClosingFeeBlocked(order("0xb2"), false), true);
  assert.equal(isClosingFeeBlocked(order("0xb2"), true), false);
  assert.equal(isClosingFeeBlocked(order("0xa2"), false), false);
});

test("the result adds up both forms of a token and skips empty balances", () => {
  const native = { isNative: true, wrapped: token(4).wrapped };
  const amounts = toAssetAmounts(
    [
      { address: "0xa1", amount: 2n },
      { address: "0xb1", amount: 3n },
      { address: "0xa2", amount: 0n },
      { address: "0x0000000000000000000000000000000000000000", amount: 7n },
    ],
    [token(1), token(2), native],
  );
  assert.deepEqual(
    amounts.map(({ asset, balance }) => [asset.wrapped.address0, balance]),
    [
      ["0xA1", 5n],
      ["0xA4", 7n],
    ],
  );
});

test("closing one position leaves the state of another alone", () => {
  const store = { exports: {} };
  const source = fs.readFileSync(
    path.join(margin, "position/[id]/stores/usePositionCloseStatusStore.ts"),
    "utf8",
  );
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  new Function("require", "module", "exports", compiled.outputText)(require, store, store.exports);
  const { usePositionCloseStore, getCloseKey, PositionCloseStatus: status } = store.exports;
  const { startClose, updateClose } = usePositionCloseStore.getState();
  const [a, b] = [getCloseKey(1, 420), getCloseKey(1, 422)];
  startClose(a, { status: status.PENDING_CLOSE, autoWithdraw: false });
  updateClose(a, { status: status.LOADING_CLOSE, hash: "0xa" });
  startClose(b, { status: status.PENDING_CLOSE, autoWithdraw: true });
  assert.deepEqual(usePositionCloseStore.getState().closes[a], {
    status: status.LOADING_CLOSE,
    autoWithdraw: false,
    hash: "0xa",
  });
});
