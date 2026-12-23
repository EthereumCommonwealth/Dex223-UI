const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

const margin = path.join(__dirname, "../app/[locale]/margin-trading");
const { outputText } = ts.transpileModule(
  fs.readFileSync(path.join(margin, "helpers/positionErc223.ts"), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } },
);
const mod = { exports: {} };
new Function("require", "module", "exports", outputText)(require, mod, mod.exports);
const { getPositionClosePayout } = mod.exports;

const token = (n) => ({ wrapped: { address0: `0xA${n}`, address1: `0xB${n}` } });
const position = (address, { balance = 5n, fee = "0xA2" } = {}) => ({
  assets: [token(1)],
  assetAddresses: [{ address, balance }],
  order: { liquidationRewardAsset: token(2), liquidationRewardAddress: fee },
});
const smart = { ownerCanReceive: false, closerCanReceive: false };
const standard = { ownerCanReceive: true, closerCanReceive: true };

test("a wallet that can receive ERC-223 gets its assets with the close", () => {
  assert.deepEqual(getPositionClosePayout(position("0xb1", { fee: "0xb2" }), standard), {
    autoWithdraw: true,
    feeBlocked: false,
  });
});

test("a smart account closes and leaves ERC-223 assets in the contract", () => {
  assert.deepEqual(getPositionClosePayout(position("0xb1"), smart), {
    autoWithdraw: false,
    feeBlocked: false,
  });
});

test("ERC-20 assets, or an empty ERC-223 balance, are still sent to a smart account", () => {
  assert.equal(getPositionClosePayout(position("0xa1"), smart).autoWithdraw, true);
  assert.equal(getPositionClosePayout(position("0xb1", { balance: 0n }), smart).autoWithdraw, true);
});

test("the owner's wallet decides about the assets, the closer's about the fee", () => {
  const p = position("0xb1", { fee: "0xb2" });
  assert.deepEqual(getPositionClosePayout(p, { ownerCanReceive: false, closerCanReceive: true }), {
    autoWithdraw: false,
    feeBlocked: false,
  });
  assert.deepEqual(getPositionClosePayout(p, { ownerCanReceive: true, closerCanReceive: false }), {
    autoWithdraw: true,
    feeBlocked: true,
  });
});

test("the estimate, the simulation and the transaction all use the chosen payout", () => {
  const hook = fs.readFileSync(path.join(margin, "position/[id]/hooks/usePositionClose.ts"), "utf8");
  const dialog = fs.readFileSync(
    path.join(margin, "position/[id]/components/PositionCloseDialog.tsx"),
    "utf8",
  );
  const args = (source) => source.match(/args: \[BigInt\(position\.id\), \w+\]/g);
  assert.deepEqual(new Set([...args(hook), ...args(dialog)]), new Set(["args: [BigInt(position.id), autoWithdraw]"]));
  assert.equal(args(hook).length + args(dialog).length, 3);
});
