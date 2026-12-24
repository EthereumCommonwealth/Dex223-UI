import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { after, before, test } from "node:test";

import {
  type Address,
  encodeFunctionData,
  getAddress,
  type Hex,
  parseAbi,
  toHex,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { ABIS, CONTRACTS } from "../src/config/contracts";
import { actionsFor, factoriesHeldBy, type Values } from "../src/lib/actions";
import { STATE_ABI } from "../src/lib/describe";
import { evaluate, pinnedSafe, type Ready, sameView } from "../src/lib/evaluate";
import type { Proposal } from "../src/lib/link";
import { getReceipt, read } from "../src/lib/rpc";
import {
  dryRunExecution,
  encodeExecution,
  EXECUTION_SUCCESS,
  hashTx,
  inspectSafe,
  prepareCreation,
  SAFE_1_4_1,
} from "../src/lib/safe";
import { NODES, PINS, testKey, THRESHOLD } from "./network.fork";

const CHAIN = 11155111;
const pin = PINS[CHAIN]!;
const accounts = [1, 2, 3, 4].map((n) => privateKeyToAccount(testKey(n)));
const collector = CONTRACTS[CHAIN].find((c) => c.kind === "collector")!;
const factory = CONTRACTS[CHAIN].find((c) => c.kind === "factory")!;
const sender = accounts[0]!.address;
/** A pool of the live factory, and one of a newer deployment that the app does not use yet. */
const REAL_POOL: Address = "0xDc5C1662095219E1ab4CBB29D71d859f0A9FBC4A";
const OTHER_FACTORY_POOL: Address = "0xCe5Ce04ceecC4Cc0Ac25bc9892fFF1C6b285Bc51";
let anvil: ChildProcess;

async function rpc<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
  const response = await fetch(NODES[CHAIN][0]!, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await response.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
}

/** Sends as any address: anvil needs no key for an impersonated account. */
async function sendAs(from: Address, to: Address, data: Hex) {
  await rpc("anvil_impersonateAccount", [from]);
  await rpc("anvil_setBalance", [from, toHex(10n ** 20n)]);
  const hash = await rpc<Hex>("eth_sendTransaction", [{ from, to, data, gas: "0x4c4b40" }]);
  for (let i = 0; i < 100; i++) {
    const receipt = await getReceipt(CHAIN, hash);
    if (receipt) {
      assert.equal(BigInt(receipt.status), 1n, "the setup transaction failed");
      return receipt;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("not mined");
}

const propose = (
  id: string,
  values: Values,
  ready: { nonce: bigint; safe: Ready["safe"] },
  held: Address[] = [],
) => {
  const action = actionsFor(CHAIN, held).find((a) => a.id === id);
  assert.ok(action, id);
  const tx = action.build(values, ready.safe);
  return {
    tx: { chain: CHAIN, safe: pin.address, ...tx, operation: 0 as const, nonce: ready.nonce },
    signatures: [] as Hex[],
  } satisfies Proposal;
};

const signAll = async (proposal: Proposal, who = [0, 1, 2]) => ({
  ...proposal,
  signatures: await Promise.all(
    who.map((n) => accounts[n]!.sign({ hash: hashTx(proposal.tx).safeTx })),
  ),
});

const ready = async (proposal: Proposal) => {
  const result = await evaluate(proposal);
  if (result.kind !== "ready") assert.fail(result.kind);
  return result;
};
const failures = (r: Ready) => r.checks.filter((c) => c.state === "fail").map((c) => c.title);

async function execute(proposal: Proposal) {
  const r = await ready(proposal);
  assert.deepEqual(failures(r), []);
  assert.equal(r.canExecute, true);
  const data = encodeExecution(proposal.tx, r.signatures, r.safe.threshold);
  await dryRunExecution(proposal.tx, sender, data);
  const receipt = await sendAs(sender, pin.address, data);
  assert.ok(
    receipt.logs.some((l) => l.topics[0] === EXECUTION_SUCCESS && l.topics[1] === r.hashes.safeTx),
    "the Safe did not report success",
  );
  return r;
}

const safeNow = async () => {
  const safe = await pinnedSafe(CHAIN);
  assert.ok(safe);
  return { safe, nonce: safe.nonce };
};

before(async () => {
  const port = new URL(NODES[CHAIN][0]!).port;
  anvil = spawn(
    "anvil",
    ["--fork-url", "https://ethereum-sepolia-rpc.publicnode.com", "--port", port, "--silent"],
    { stdio: "inherit" },
  );
  for (let i = 0; ; i++) {
    const up = await rpc("eth_chainId").catch(() => null);
    if (up) break;
    if (i > 40) throw new Error("anvil did not start");
    await new Promise((r) => setTimeout(r, 250));
  }
});
after(() => anvil.kill());

test("the whole life of the Safe", async (t) => {
  await t.test("it is created at the predicted address and passes every check", async () => {
    const owners = pin.owners.map((o) => o.address);
    const plan = await prepareCreation(CHAIN, owners, THRESHOLD);
    assert.equal(plan.exists, false);
    assert.equal(plan.address, pin.address);
    await sendAs(sender, SAFE_1_4_1.proxyFactory, plan.data);
    const { safe } = await safeNow();
    assert.deepEqual(
      safe.checks.filter((c) => c.state !== "pass"),
      [],
    );
    assert.deepEqual(safe.owners, owners);
    assert.equal((await prepareCreation(CHAIN, owners, THRESHOLD)).exists, true);
  });

  await t.test("a Safe created another way is refused, although its lists look right", async () => {
    const owners = pin.owners.map((o) => o.address);
    const plan = await prepareCreation(CHAIN, owners, THRESHOLD);
    // The last argument is the number that, with the setup call, decides the address.
    const data = `${plan.data.slice(0, 10 + 128)}${toHex(1n, { size: 32 }).slice(2)}${plan.data.slice(10 + 192)}`;
    const receipt = await sendAs(sender, SAFE_1_4_1.proxyFactory, data as Hex);
    const created = receipt.logs.find((l) => l.address === SAFE_1_4_1.proxyFactory.toLowerCase());
    const other = getAddress(`0x${created!.topics[1]!.slice(26)}`);
    assert.notEqual(other, pin.address);
    const state = await inspectSafe(CHAIN, other, pin);
    assert.equal(state.ok, false);
    assert.deepEqual(
      state.checks.filter((c) => c.state === "fail").map((c) => c.title),
      ["Not created the expected way"],
    );
  });

  await t.test("an empty test proposal needs exactly three owners", async () => {
    const empty = propose("safe:empty", {}, await safeNow());
    const two = await ready(await signAll(empty, [0, 1]));
    assert.equal(two.canSign, true);
    assert.equal(two.canExecute, false);
    await execute(await signAll(empty, [3, 1, 2]));
    const again = await ready(await signAll(empty));
    assert.equal(again.used, true);
    assert.equal(again.canSign, false);
    assert.equal(again.canExecute, false);
  });

  await t.test("it takes over the fee collector and uses it", async () => {
    const accept = propose(`${collector.address}:accept`, {}, await safeNow());
    // Before the owner offers it, the test run has to fail and keep signing off.
    assert.deepEqual(failures(await ready(accept)), ["This transaction would fail"]);
    const owner = await read(CHAIN, collector.address, STATE_ABI, "owner");
    await sendAs(
      owner,
      collector.address,
      encodeFunctionData({
        abi: parseAbi(["function transferOwnership(address)"]),
        functionName: "transferOwnership",
        args: [pin.address],
      }),
    );
    const first = await execute(await signAll(accept));
    assert.equal(await first.description!.change!.read(), first.description!.change!.after);

    const fee = propose(
      `${collector.address}:default-fee`,
      { fee0: "5", fee1: "0" },
      await safeNow(),
    );
    const done = await execute(await signAll(fee));
    assert.equal(await done.description!.change!.read(), done.description!.change!.after);

    // The factory belongs to the collector, so this goes through its execute function.
    const tier = propose(`${factory.address}:tier`, { fee: "123", spacing: "7" }, await safeNow());
    // An owner who read the old fee is shown the page again instead of signing.
    const shown = await ready(fee);
    assert.equal(sameView(shown, await ready(fee)), true);
    assert.equal(sameView({ ...shown, now: "Off" }, shown), false);
    const enabled = await execute(await signAll(tier));
    assert.match(await enabled.description!.change!.read(), /tick spacing 7/);
  });

  await t.test("a wrong ownership offer can be withdrawn", async () => {
    const stranger = privateKeyToAccount(testKey(9)).address;
    const offer = (owner: Address, at: Awaited<ReturnType<typeof safeNow>>) =>
      propose(`${collector.address}:transfer`, { owner }, at);
    await execute(await signAll(offer(stranger, await safeNow())));
    assert.equal(await read(CHAIN, collector.address, STATE_ABI, "pendingOwner"), stranger);
    const withdrawn = await execute(await signAll(offer(pin.address, await safeNow())));
    assert.match(withdrawn.description!.title, /Withdraw/);
    assert.equal(await read(CHAIN, collector.address, STATE_ABI, "pendingOwner"), pin.address);
    assert.equal(await read(CHAIN, collector.address, STATE_ABI, "owner"), pin.address);
  });

  await t.test("the factory can be moved from the collector to the Safe", async () => {
    const snapshot = await rpc("evm_snapshot");
    const move = propose(`${factory.address}:owner`, { owner: pin.address }, await safeNow());
    await execute(await signAll(move));
    assert.equal(await read(CHAIN, factory.address, STATE_ABI, "owner"), pin.address);
    // From here the Safe calls the factory itself. The way through the collector stopped working.
    const at = await safeNow();
    const values = { fee: "77", spacing: "3" };
    const stale = propose(`${factory.address}:tier`, values, at);
    assert.deepEqual(failures(await ready(stale)), ["This transaction would fail"]);
    const held = await factoriesHeldBy(CHAIN, pin.address);
    assert.deepEqual(held, [factory.address]);
    await execute(await signAll(propose(`${factory.address}:tier`, values, at, held)));
    await rpc("evm_revert", [snapshot]);
  });

  await t.test(
    "sending more ETH than the Safe holds is explained, not a node failure",
    async () => {
      const { safe, nonce } = await safeNow();
      const values = { asset: "ETH", amount: "2", to: sender };
      const next = await ready(propose("safe:send", values, { safe, nonce }));
      assert.deepEqual(failures(next), ["This transaction would fail"]);
      assert.equal(next.canSign, false);
      // An earlier number may bring the money in, so a later one is only warned about.
      const later = await ready(propose("safe:send", values, { safe, nonce: nonce + 1n }));
      assert.deepEqual(failures(later), []);
      assert.equal(later.canSign, true);
    },
  );

  await t.test("only pools of the collector's factory are accepted", async () => {
    const at = await safeNow();
    const set = (pool: Address) =>
      propose(`${collector.address}:pool-fee`, { pool, fee0: "4", fee1: "4", custom: "yes" }, at);
    assert.deepEqual(failures(await ready(set(REAL_POOL))), []);
    for (const other of [OTHER_FACTORY_POOL, factory.address]) {
      assert.ok(failures(await ready(set(other))).includes("Not a DEX223 pool"), other);
    }
  });

  await t.test("the last listing price cannot be removed", async () => {
    const [core, free] = CONTRACTS[CHAIN].filter((c) => c.kind === "listing");
    const price = async (listing: Address, token: Address, amount: bigint) => {
      const { nonce } = await safeNow();
      const data = encodeFunctionData({
        abi: ABIS.listing,
        functionName: "setPaymentPrice",
        args: [token, amount],
      });
      return {
        tx: { chain: CHAIN, safe: pin.address, to: listing, value: 0n, data, operation: 0, nonce },
        signatures: [],
      } satisfies Proposal;
    };
    for (const listing of [core!, free!]) {
      const owner = await read(CHAIN, listing.address, STATE_ABI, "owner");
      await sendAs(
        owner,
        listing.address,
        encodeFunctionData({
          abi: ABIS.listing,
          functionName: "transferOwnership",
          args: [pin.address],
        }),
      );
    }
    const prices = await read(CHAIN, core!.address, STATE_ABI, "getPrices");
    assert.ok(prices.length > 1);
    for (const { token } of prices.slice(1)) {
      const done = await execute(await signAll(await price(core!.address, token, 0n)));
      assert.equal(await done.description!.change!.read(), done.description!.change!.after);
    }
    const queued = await price(core!.address, prices[0]!.token, 0n);
    queued.tx.nonce += 1n;
    assert.deepEqual(failures(await ready(queued)), ["Sign this only when it is next"]);
    const last = await ready(await price(core!.address, prices[0]!.token, 0n));
    assert.deepEqual(failures(last), ["Listing would become free for everyone"]);
    assert.equal(last.canSign, false);
    const first = await ready(await price(free!.address, zeroAddress, 5n));
    assert.deepEqual(failures(first), []);
    assert.ok(first.checks.some((c) => c.title === "Listing here is free today"));
  });

  await t.test("a later number waits its turn", async () => {
    const { safe, nonce } = await safeNow();
    const later = await signAll(propose("safe:empty", {}, { safe, nonce: nonce + 1n }));
    const r = await ready(later);
    assert.equal(r.canSign, true);
    assert.equal(r.canExecute, false);
  });

  await t.test("replacing any owner builds a valid transaction", async () => {
    const { safe, nonce } = await safeNow();
    for (const old of safe.owners) {
      const next = privateKeyToAccount(testKey(9)).address;
      const swap = propose("safe:swap-owner", { old, new: next }, { safe, nonce });
      assert.deepEqual(failures(await ready(swap)), []);
    }
  });

  await t.test("a new module, guard, owner or threshold turns signing off", async () => {
    const abi = parseAbi([
      "function enableModule(address module)",
      "function changeThreshold(uint256 threshold)",
      "function addOwnerWithThreshold(address owner, uint256 threshold)",
      "function setFallbackHandler(address handler)",
    ]);
    const stranger = privateKeyToAccount(testKey(9)).address;
    const empty = propose("safe:empty", {}, await safeNow());
    const changes: [Hex, RegExp][] = [
      [
        encodeFunctionData({ abi, functionName: "enableModule", args: [factory.address] }),
        /module or guard/,
      ],
      [encodeFunctionData({ abi, functionName: "changeThreshold", args: [1n] }), /Owners do not/],
      [
        encodeFunctionData({ abi, functionName: "addOwnerWithThreshold", args: [stranger, 3n] }),
        /Owners do not/,
      ],
      [
        encodeFunctionData({ abi, functionName: "setFallbackHandler", args: [stranger] }),
        /fallback handler/,
      ],
    ];
    for (const [data, expected] of changes) {
      const snapshot = await rpc("evm_snapshot");
      await sendAs(pin.address, pin.address, data);
      const r = await evaluate(await signAll(empty));
      if (r.kind !== "safe-problem") assert.fail(r.kind);
      const failed = r.safe.checks.filter((c) => c.state === "fail").map((c) => c.title);
      assert.match(failed.join(), expected);
      await rpc("evm_revert", [snapshot]);
    }
    assert.deepEqual(failures(await ready(empty)), []);
  });
});
