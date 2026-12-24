import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  type Address,
  concat,
  encodeFunctionData,
  getAddress,
  hashTypedData,
  type Hex,
  parseAbi,
  recoverTypedDataAddress,
  toHex,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { ABIS, CONTRACTS } from "../src/config/contracts";
import { type ChainId, NODES } from "../src/config/network";
import { actionsFor, type Values } from "../src/lib/actions";
import { confirmsAddress, explain } from "../src/lib/describe";
import { decodeProposal, encodeProposal, payloadFromInput, proposalHash } from "../src/lib/link";
import {
  encodeExecution,
  hashTx,
  normalizeSignature,
  SAFE_ABI,
  SAFE_TX_TYPES,
  type SafeState,
  type SafeTx,
  typedData,
  verifySignatures,
} from "../src/lib/safe";
import { testKey } from "./mock";

const accounts = [1, 2, 3, 4, 5].map((n) => privateKeyToAccount(testKey(n)));
const owners = accounts.slice(0, 4).map((a) => a.address);
const outsider = accounts[4]!;
const SAFE: Address = "0x7B4d5E1a09C288Fe3A61d04B27E9C5f31A6D420b".toLowerCase() as Address;
const safeAddress = getAddress(SAFE);
const state: SafeState = {
  address: safeAddress,
  owners,
  threshold: 3,
  nonce: 4n,
  balance: 0n,
  checks: [],
  ok: true,
};
const COLLECTOR = CONTRACTS[1].find((c) => c.kind === "collector")!;
const FACTORY_V2 = CONTRACTS[1].find((c) => c.name === "Factory v2")!;
const FACTORY_V1 = CONTRACTS[1].find((c) => c.name === "Factory v1")!;
const LISTING = CONTRACTS[1].find((c) => c.kind === "listing")!;

const make = (over: Partial<SafeTx> = {}): SafeTx => ({
  chain: 1,
  safe: safeAddress,
  to: COLLECTOR.address,
  value: 0n,
  data: encodeFunctionData({
    abi: ABIS.collector,
    functionName: "setDefaultFeeProtocol",
    args: [4, 4],
  }),
  operation: 0,
  nonce: 4n,
  ...over,
});
const sign = (n: number, tx: SafeTx) => accounts[n]!.sign({ hash: hashTx(tx).safeTx });
const refusal = (tx: SafeTx) => {
  const result = explain(tx, state);
  assert.equal(result.ok, false, "expected this to be blocked");
  return result.ok ? "" : result.blocked.reasons.map((r) => r.title).join("; ");
};
const described = (tx: SafeTx) => {
  const result = explain(tx, state);
  if (!result.ok) assert.fail(JSON.stringify(result.blocked.reasons));
  return result.description;
};

test("the hash equals an independent EIP-712 calculation", () => {
  const tx = make({ nonce: 12345678901234567890n, value: 0n });
  const expected = hashTypedData({
    domain: { chainId: tx.chain, verifyingContract: tx.safe },
    types: SAFE_TX_TYPES,
    primaryType: "SafeTx",
    message: {
      to: tx.to,
      value: tx.value,
      data: tx.data,
      operation: 0,
      safeTxGas: 0n,
      baseGas: 0n,
      gasPrice: 0n,
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: tx.nonce,
    },
  });
  assert.equal(hashTx(tx).safeTx, expected);
});

test("what the wallet is asked to sign is the transaction shown", async () => {
  const tx = make();
  const data = JSON.parse(typedData(tx));
  const signature = await accounts[0]!.signTypedData(data);
  assert.equal(await recoverTypedDataAddress({ ...data, signature }), owners[0]);
  const { valid } = await verifySignatures(hashTx(tx).safeTx, owners, [signature]);
  assert.equal(valid[0]?.owner, owners[0]);
});

test("every field, the network and the Safe change the hash", () => {
  const base = hashTx(make()).safeTx;
  const changes: Partial<SafeTx>[] = [
    { chain: 11155111 },
    { safe: outsider.address },
    { to: LISTING.address },
    { value: 1n },
    { data: "0x" },
    { operation: 1 },
    { nonce: 5n },
  ];
  for (const change of changes) assert.notEqual(hashTx(make(change)).safeTx, base);
});

test("signatures count once per current owner", async () => {
  const tx = make();
  const hash = hashTx(tx).safeTx;
  const good = await sign(0, tx);
  const { valid, dropped } = await verifySignatures(hash, owners, [
    good,
    good.toUpperCase().replace("0X", "0x"),
    await outsider.sign({ hash }),
    await sign(1, make({ nonce: 5n })),
    await sign(2, tx),
    "0x1234",
  ]);
  assert.deepEqual(new Set(valid.map((v) => v.owner)), new Set([owners[0], owners[2]]));
  assert.equal(dropped, 3);
});

test("signature forms the Safe treats differently are refused", async () => {
  const good = await sign(0, make());
  const withV = (v: string) => `${good.slice(0, 130)}${v}`;
  assert.equal(normalizeSignature(withV("00")), withV("1b"));
  // 0 = contract signature, 1 = pre-approved hash, above 30 = eth_sign in the Safe contract.
  for (const v of ["1f", "20", "02", "ff"]) assert.equal(normalizeSignature(withV(v)), null);
  const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const highS = toHex(n - BigInt(`0x${good.slice(66, 130)}`), { size: 32 }).slice(2);
  assert.equal(normalizeSignature(`${good.slice(0, 66)}${highS}1b`), null);
});

test("execution needs the threshold and sorts signatures by owner", async () => {
  const tx = make();
  const all = await Promise.all([0, 1, 2, 3].map((n) => sign(n, tx)));
  const { valid } = await verifySignatures(hashTx(tx).safeTx, owners, all.reverse());
  assert.throws(() => encodeExecution(tx, valid.slice(0, 2), 3));
  const sorted = valid.map((v) => BigInt(v.owner));
  assert.deepEqual(
    sorted,
    [...sorted].sort((a, b) => (a < b ? -1 : 1)),
  );
  assert.ok(
    encodeExecution(tx, valid, 3).includes(
      concat(valid.slice(0, 3).map((v) => v.signature)).slice(2),
    ),
  );
});

test("a link carries the proposal unchanged", async () => {
  const proposal = { tx: make({ value: 2n ** 200n }), signatures: [await sign(0, make())] };
  assert.deepEqual(decodeProposal(encodeProposal(proposal)), proposal);
  const url = `https://example.org/${proposalHash(proposal)}`;
  assert.deepEqual(decodeProposal(payloadFromInput(url)!), proposal);
});

test("damaged or stretched links are refused", () => {
  const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  // One letter in the wrong case breaks the address checksum, as a typo would.
  const wrongCase = safeAddress.replace(/[a-f]/, (c) => c.toUpperCase());
  const good = [1, 1, safeAddress, COLLECTOR.address, "0", "0x", 0, "4", []];
  assert.ok(decodeProposal(encode(good)));
  const bad: [number, unknown][] = [
    [0, 2],
    [1, 5],
    [1, "1"],
    [2, "0x12"],
    [2, wrongCase],
    [3, null],
    [4, "-1"],
    [4, "01"],
    [4, 1],
    [4, (2n ** 256n).toString()],
    [5, "0x123"],
    [5, "0xzz"],
    [6, 2],
    [7, (2n ** 64n).toString()],
    [8, ["0x12"]],
    [8, Array(21).fill(`0x${"11".repeat(65)}`)],
    [8, "x"],
  ];
  for (const [i, value] of bad) {
    const copy: unknown[] = [...good];
    copy[i] = value;
    assert.equal(decodeProposal(encode(copy)), null, `position ${i}: ${String(value)}`);
  }
  assert.equal(decodeProposal(encode([...good, "extra"])), null);
  assert.equal(decodeProposal(encode({ to: 1 })), null);
  assert.equal(decodeProposal("%%%"), null);
  assert.equal(decodeProposal("A".repeat(30_000)), null);
});

test("dangerous or unclear transactions are blocked", () => {
  const known = make();
  assert.match(refusal(make({ operation: 1 })), /delegatecall/);
  assert.match(refusal(make({ to: outsider.address })), /Unknown contract/);
  assert.match(refusal(make({ value: 1n })), /Unexpected ETH/);
  assert.match(refusal(make({ data: `${known.data}00` as Hex })), /Unknown function/);
  assert.match(refusal(make({ data: known.data.slice(0, -2) as Hex })), /Unknown function/);
  assert.match(refusal(make({ data: "0xdeadbeef" })), /Unknown function/);
  assert.match(refusal(make({ data: "0x" })), /Unknown function/);
});

test("Safe settings that hand over control are blocked", () => {
  const admin = parseAbi([
    "function enableModule(address)",
    "function setGuard(address)",
    "function setFallbackHandler(address)",
    "function disableModule(address,address)",
  ]);
  for (const functionName of ["enableModule", "setGuard", "setFallbackHandler"] as const) {
    const data = encodeFunctionData({ abi: admin, functionName, args: [outsider.address] });
    assert.match(refusal(make({ to: safeAddress, data })), /Unsupported change/);
  }
  for (const n of [0n, 1n, 5n]) {
    const data = encodeFunctionData({ abi: SAFE_ABI, functionName: "changeThreshold", args: [n] });
    assert.match(refusal(make({ to: safeAddress, data })), /Unsafe number/);
  }
  const swap = (from: Address, to: Address) =>
    make({
      to: safeAddress,
      data: encodeFunctionData({
        abi: SAFE_ABI,
        functionName: "swapOwner",
        args: ["0x0000000000000000000000000000000000000001", from, to],
      }),
    });
  assert.match(refusal(swap(outsider.address, SAFE)), /Unusable owner/);
  assert.match(refusal(swap(owners[0]!, owners[1]!)), /Unusable owner/);
  assert.equal(described(swap(owners[0]!, outsider.address)).impact, "high");
});

test("a call inside the collector is unwrapped and judged on its own", () => {
  const inner = encodeFunctionData({
    abi: ABIS.factory,
    functionName: "setOwner",
    args: [outsider.address],
  });
  const wrap = (target: Address, value: bigint, data: Hex) =>
    make({
      data: encodeFunctionData({
        abi: ABIS.collector,
        functionName: "execute",
        args: [target, value, data],
      }),
    });
  const d = described(wrap(FACTORY_V1.address, 0n, inner));
  assert.equal(d.impact, "high");
  assert.equal(d.confirm?.[0]?.address, outsider.address);
  assert.match(d.title, /Factory v1/);
  assert.match(refusal(wrap(FACTORY_V2.address, 0n, inner)), /Unknown contract inside/);
  assert.match(refusal(wrap(outsider.address, 0n, inner)), /Unknown contract inside/);
  assert.match(refusal(wrap(FACTORY_V1.address, 1n, inner)), /Unexpected ETH/);
  assert.match(refusal(wrap(FACTORY_V1.address, 0n, `${inner}00`)), /Unknown function/);
});

test("a factory can come back from the collector, and a wrong offer can be withdrawn", () => {
  const viaCollector = (next: Address) =>
    make({
      data: encodeFunctionData({
        abi: ABIS.collector,
        functionName: "execute",
        args: [
          FACTORY_V1.address,
          0n,
          encodeFunctionData({ abi: ABIS.factory, functionName: "setOwner", args: [next] }),
        ],
      }),
    });
  const back = described(viaCollector(safeAddress));
  assert.match(back.title, /from the fee collector to this Safe/);
  assert.match(back.summary, /no longer collect/);
  assert.equal(back.impact, "high");
  assert.equal(back.confirm?.[0]?.address, safeAddress);
  assert.match(described(viaCollector(outsider.address)).summary, /no longer collect/);
  assert.match(refusal(viaCollector(COLLECTOR.address)), /No change/);

  const direct = (contract: { address: Address }, abi: typeof ABIS.listing | typeof ABIS.oracle) =>
    make({
      to: contract.address,
      data: encodeFunctionData({ abi, functionName: "transferOwnership", args: [safeAddress] }),
    });
  assert.match(described(direct(COLLECTOR, ABIS.oracle)).title, /Withdraw the ownership offer/);
  assert.match(refusal(direct(LISTING, ABIS.listing)), /No change/);
});

test("ownership and money always need the address typed", () => {
  const transfer = make({
    to: FACTORY_V2.address,
    data: encodeFunctionData({
      abi: ABIS.factory,
      functionName: "setOwner",
      args: [outsider.address],
    }),
  });
  const send = make({ to: outsider.address, value: 5n, data: "0x" });
  for (const tx of [transfer, send]) {
    assert.equal(described(tx).impact, "high");
    assert.equal(described(tx).confirm?.[0]?.address, outsider.address);
  }
  assert.match(refusal(make({ to: zeroAddress, value: 5n, data: "0x" })), /Unusable recipient/);
});

test("typing one end of an address is not enough", () => {
  const address: Address = "0x9A3f04C1b2D7e8F5a6B0c1D2e3F4a5B6c7d841C7";
  for (const text of [
    address,
    address.toLowerCase(),
    "9a3f04c1c7d841c7",
    " 0x9A3f 04C1 … c7d8 41C7 ",
    "0x9A3f04C1...c7d841C7",
  ]) {
    assert.equal(confirmsAddress(text, address), true, text);
  }
  for (const text of [
    "",
    "0x",
    "d841C7",
    "c7d841C7",
    "9a3f04c1",
    "9a3f04c1c7d841c8",
    "0x9a3f…41C7",
  ]) {
    assert.equal(confirmsAddress(text, address), false, text);
  }
});

test("a factory the Safe owns itself is called directly", () => {
  const id = `${FACTORY_V1.address}:tier`;
  const build = (held: Address[]) =>
    actionsFor(1, held)
      .find((a) => a.id === id)!
      .build({ fee: "100", spacing: "1" }, state);
  assert.equal(build([]).to, COLLECTOR.address);
  assert.equal(build([FACTORY_V1.address]).to, FACTORY_V1.address);
  assert.equal(described(make(build([FACTORY_V1.address]))).impact, "medium");
});

test("listing web addresses cannot hide characters", () => {
  const url = (text: string) =>
    make({
      to: LISTING.address,
      data: encodeFunctionData({ abi: ABIS.listing, functionName: "updateMe", args: [text] }),
    });
  assert.equal(described(url("https://app.dex223.io/")).impact, "low");
  for (const text of ["javascript:alert(1)", "https://a\u202Eb.io", "http://a.io", "https://a b"]) {
    assert.match(refusal(url(text)), /Unusable link/);
  }
});

test("every offered action is one the app can explain, with the same impact", () => {
  const values: Values = {
    fee0: "4",
    fee1: "0",
    pool: outsider.address,
    custom: "yes",
    revenue: outsider.address,
    owner: outsider.address,
    fee: "100",
    spacing: "1",
    asset: "ETH",
    price: "0.5",
    amount: "1.25",
    url: "https://app.dex223.io/",
    a: outsider.address,
    b: owners[0]!,
    minimum: "1000",
    to: outsider.address,
    old: owners[2]!,
    new: outsider.address,
    threshold: "2",
  };
  for (const chain of [1, 11155111] as ChainId[]) {
    const actions = actionsFor(chain);
    assert.equal(new Set(actions.map((a) => a.id)).size, actions.length);
    for (const action of actions) {
      const tx = make({ chain, ...action.build(values, state) });
      const d = described(tx);
      assert.equal(d.impact, action.impact, action.id);
      assert.equal(d.confirm !== undefined, d.impact === "high", action.id);
    }
  }
});

test("the browser may contact exactly the listed nodes", () => {
  const config = JSON.parse(readFileSync("vercel.json", "utf8"));
  const find = (key: string): string =>
    config.headers[0].headers.find((h: { key: string }) => h.key === key).value;
  const policy = Object.fromEntries(
    find("Content-Security-Policy")
      .split("; ")
      .map((d) => [d.split(" ")[0], d.split(" ").slice(1)]),
  );
  const hosts = Object.values(NODES).flatMap((urls) => urls.map((u) => new URL(u).origin));
  assert.deepEqual(new Set(policy["connect-src"]), new Set(hosts));
  assert.deepEqual(policy["default-src"], ["'none'"]);
  assert.deepEqual(policy["script-src"], ["'self'"]);
  assert.deepEqual(policy["style-src"], ["'self'"]);
  assert.deepEqual(policy["frame-ancestors"], ["'none'"]);
  // Three different operators per network, so two matching answers mean something.
  for (const urls of Object.values(NODES)) {
    const operators = urls.map((u) => new URL(u).hostname.split(".").slice(-2).join("."));
    assert.equal(new Set(operators).size, 3);
  }
});
