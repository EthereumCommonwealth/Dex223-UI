import assert from "node:assert/strict";
import { test } from "node:test";

import { type Address, encodeFunctionResult, type Hex, pad } from "viem";

import { NODES } from "../src/config/network";
import { agree, getReceipt, NodesError, RevertError } from "../src/lib/rpc";
import { inspectSafe, SAFE_ABI, SINGLETON } from "../src/lib/safe";
import { DOWN, fakeNodes, NodeSays, REVERT, skipWaits, word } from "./mock";

skipWaits();

const urls = NODES[1];
const A: Address = "0x1111111111111111111111111111111111111111";
const ask = () => agree<Hex>(1, "eth_call", [{ to: A, data: "0x" }, "latest"]);
const reason = (expected: string) => (e: unknown) =>
  e instanceof NodesError && e.reason === expected;

test("nodes: matching answers pass, also with one node down", async () => {
  fakeNodes(urls, () => "0xAB");
  assert.equal(await ask(), "0xab");
  fakeNodes(urls, (_, __, node) => (node === 0 ? DOWN : "0xab"));
  assert.equal(await ask(), "0xab");
});

test("nodes: one lying node stops everything", async () => {
  fakeNodes(urls, (_, __, node) => (node === 2 ? "0xff" : "0xab"));
  await assert.rejects(ask, reason("disagree"));
});

test("nodes: a different answer is still reported when a node drops out later", async () => {
  let calls = 0;
  fakeNodes(urls, (_, __, node) =>
    calls++ >= 3 && node > 0 ? DOWN : node === 2 ? "0xff" : "0xab",
  );
  await assert.rejects(ask, reason("disagree"));
});

test("nodes: a receipt nobody can give is node trouble, not a slow network", async () => {
  fakeNodes(urls, (_, __, node) => (node === 0 ? null : DOWN));
  await assert.rejects(() => getReceipt(1, "0xaa"), reason("unreachable"));
  fakeNodes(urls, () => null);
  assert.equal(await getReceipt(1, "0xaa"), null);
});

test("nodes: a single answer is not enough", async () => {
  fakeNodes(urls, (_, __, node) => (node === 0 ? "0xab" : DOWN));
  await assert.rejects(ask, reason("unreachable"));
});

test("nodes: a refusal by the contract is an answer, and has to be unanimous", async () => {
  fakeNodes(urls, () => REVERT);
  await assert.rejects(ask, (e) => e instanceof RevertError);
  fakeNodes(urls, (_, __, node) => (node === 1 ? "0x01" : REVERT));
  await assert.rejects(ask, reason("disagree"));
});

test("nodes: a call that fails without the word revert is an answer, node trouble is not", async () => {
  for (const text of [
    "insufficient funds for gas * price + value: address 0x11 have 0 want 1",
    "insufficient balance for transfer",
    "out of gas",
    "invalid opcode: INVALID",
    // USDT sent above the balance, as all three mainnet nodes report it.
    "EVM error: InvalidFEOpcode",
  ]) {
    fakeNodes(urls, () => new NodeSays(-32000, text));
    await assert.rejects(ask, (e) => e instanceof RevertError, text);
  }
  for (const text of ["rate limit exceeded", "header not found", "internal error"]) {
    fakeNodes(urls, () => new NodeSays(-32000, text));
    await assert.rejects(ask, reason("unreachable"), text);
  }
});

test("nodes: a node one block behind is asked again", async () => {
  let calls = 0;
  fakeNodes(urls, (_, __, node) => (node === 0 && calls++ === 0 ? "0x01" : "0x02"));
  assert.equal(await ask(), "0x02");
});

test("nodes: a receipt needs two nodes that match", async () => {
  const receipt = { status: "0x1", blockNumber: "0x1", transactionHash: "0xAA", logs: [] };
  fakeNodes(urls, (_, __, node) => (node === 0 ? receipt : null));
  assert.equal(await getReceipt(1, "0xaa"), null);
  fakeNodes(urls, (_, __, node) => (node === 0 ? { ...receipt, status: "0x0" } : receipt));
  assert.equal(await getReceipt(1, "0xaa"), null);
  fakeNodes(urls, (_, __, node) => (node === 0 ? { ...receipt, extra: 1 } : receipt));
  assert.equal((await getReceipt(1, "0xaa"))?.status, "0x1");
});

test("a contract that is not the Safe is never asked who its owners are", async () => {
  let called = false;
  fakeNodes(urls, (method) => {
    if (method === "eth_call") called = true;
    return method === "eth_getCode" ? "0x6001" : pad(SINGLETON, { size: 32 });
  });
  const state = await inspectSafe(1, A, {
    threshold: 3,
    owners: [],
    created: { owners: [], threshold: 3 },
  });
  assert.equal(state.ok, false);
  assert.equal(called, false);
  assert.ok(encodeFunctionResult({ abi: SAFE_ABI, functionName: "nonce", result: 1n }) === word(1));
});
