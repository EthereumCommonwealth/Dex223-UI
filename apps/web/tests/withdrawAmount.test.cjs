const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

const file = path.join(__dirname, "../hooks/useWithdraw.ts");
const TOKEN = "0x1111111111111111111111111111111111111111";
const USER = "0x3333333333333333333333333333333333333333";
const DEPOSITED = 110n;

function handlerSource() {
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  let found;
  (function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText() === "writeTokenWithdraw") found = node;
    ts.forEachChild(node, visit);
  })(source);
  assert.ok(found, "writeTokenWithdraw not found");
  return ts.transpileModule(`return (${found.initializer.arguments[0].getText()});`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
}

async function withdraw(typed, { neverConfirms = false, walletRejects = false, noDetails = false, entry, later, mined = "0xhash" } = {}) {
  const sent = { statuses: [], toasts: 0 };
  const deps = {
    amountToWithdraw: DEPOSITED,
    contractAddress: "0x2222222222222222222222222222222222222222",
    token: { isToken: true, symbol: "T", decimals: 0 },
    address: USER,
    chainId: 11155111,
    params: { functionName: "withdraw", args: [TOKEN, USER, DEPOSITED] },
    publicClient: {
      estimateContractGas: async (p) => ((sent.estimated = p.args), 50_000n),
      simulateContract: async (p) => ({ request: p }),
    },
    walletClient: {
      writeContract: async (p) => {
        if (walletRejects) throw new Error("rejected");
        sent.written = p.args;
        return "0xhash";
      },
    },
    customGasLimit: undefined,
    NONCE_LOOKUP_TIMEOUT: 20,
    gasSettings: {},
    gasModel: 0,
    setStatus: (s) => sent.statuses.push(s),
    setHash: (h) => (sent.hash = h),
    setRefreshDepositsTrigger: () => {},
    addRecentTransaction: (tx) => (sent.recent = tx),
    addToast: () => sent.toasts++,
    getTransactionWithRetries: async () => {
      if (noDetails === "slow") {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return { nonce: 7 };
      }
      if (noDetails) throw new Error("Transaction not found after retries.");
      return { nonce: 1 };
    },
    useRecentTransactionsStore: {
      getState: () => ({
        updateTransactionNonce: (...args) => (sent.lateNonce = args),
        transactions: entry ? { [USER]: [{ id: "0xhash", ...entry }] } : {},
      }),
    },
    waitForSentTransaction: async ({ getHashes }) => {
      getHashes();
      if (later) Object.assign(entry, later);
      sent.waitedFor = getHashes();
      return neverConfirms ? undefined : { status: "success", transactionHash: mined };
    },
    stringifyObject: (o) => o,
    getAbiItem: () => ({}),
    formatUnits: (v) => v.toString(),
    AllowanceStatus: { INITIAL: "initial", PENDING: "pending", LOADING: "loading", SUCCESS: "success" },
    RecentTransactionTitleTemplate: {},
    Standard: {},
    NONFUNGIBLE_POSITION_MANAGER_ABI: [],
  };
  await new Function(...Object.keys(deps), handlerSource())(...Object.values(deps))(typed);
  return sent;
}

test("a typed amount is what the transaction withdraws, and what history shows", async () => {
  const sent = await withdraw(10n);
  assert.deepEqual(sent.written, [TOKEN, USER, 10n]);
  assert.deepEqual(sent.estimated, [TOKEN, USER, 10n]);
  assert.deepEqual(sent.recent.params.args, [TOKEN, USER, 10n]);
  assert.equal(sent.recent.title.amount, "10");
});

test("without a typed amount the whole deposit is withdrawn", async () => {
  const sent = await withdraw(undefined);
  assert.deepEqual(sent.written, [TOKEN, USER, DEPOSITED]);
});

test("zero sends nothing: the contract would withdraw the whole deposit", async () => {
  const sent = await withdraw(0n);
  assert.equal(sent.written, undefined);
  assert.deepEqual(sent.statuses, []);
});

test("a sent withdrawal keeps its hash and history when the node does not return it", async () => {
  const sent = await withdraw(10n, { noDetails: true });
  assert.equal(sent.hash, "0xhash");
  assert.equal(sent.recent.hash, "0xhash");
  assert.equal(sent.recent.nonce, undefined);
  assert.equal(sent.statuses.at(-1), "success");
});

test("a withdrawal that is never confirmed ends with a message, not an endless spinner", async () => {
  const sent = await withdraw(10n, { neverConfirms: true });
  assert.deepEqual(sent.statuses, ["pending", "loading", "initial"]);
  assert.equal(sent.toasts, 1);
});

function waitForSentTransaction() {
  const source = fs.readFileSync(path.join(__dirname, "../functions/waitForSentTransaction.ts"), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const exported = {};
  new Function("exports", "console", outputText)(exported, { log: () => {} });
  return exported.waitForSentTransaction;
}

test("a canceled withdrawal is not shown as done", async () => {
  const entry = { hash: "0xcancel", replacement: "cancelled" };
  const canceled = await withdraw(10n, { entry, mined: "0xcancel" });
  assert.deepEqual(canceled.waitedFor, ["0xhash", "0xcancel"]);
  assert.equal(canceled.statuses.at(-1), "initial");
  // The cancellation came too late: the withdrawal itself was mined.
  const tooLate = await withdraw(10n, { entry, mined: "0xhash" });
  assert.equal(tooLate.statuses.at(-1), "success");
});

test("sped up, then canceled: every hash is checked, and the sped-up one counts as done", async () => {
  const sent = await withdraw(10n, {
    entry: { hash: "0xfaster", replacement: "repriced" },
    later: { hash: "0xcancel", replacement: "cancelled" },
    mined: "0xfaster",
  });
  assert.deepEqual(sent.waitedFor, ["0xhash", "0xfaster", "0xcancel"]);
  assert.equal(sent.statuses.at(-1), "success");
});

test("a cancellation that was itself sped up still counts as canceled", async () => {
  const sent = await withdraw(10n, {
    entry: { hash: "0xcancel1", replacement: "cancelled" },
    later: { hash: "0xcancel2", replacement: "cancelled" },
    mined: "0xcancel1",
  });
  assert.equal(sent.statuses.at(-1), "initial");
});

test("a slow lookup does not hold back the history entry, and Speed Up gets its nonce later", async () => {
  const started = Date.now();
  const sent = await withdraw(10n, { noDetails: "slow" });
  assert.ok(Date.now() - started < 150);
  assert.equal(sent.recent.hash, "0xhash");
  assert.equal(sent.recent.nonce, undefined);
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.deepEqual(sent.lateNonce, ["0xhash", 7, USER]);
});

async function waitFor(minedHash, { hashes = ["0x1", "0x2"], failFirst = 0 } = {}) {
  let calls = 0;
  const publicClient = {
    getTransactionReceipt: async ({ hash }) => {
      if (++calls <= failFirst || hash !== minedHash) throw new Error("no receipt");
      return { status: "success", transactionHash: hash };
    },
  };
  return waitForSentTransaction()({
    getHashes: () => hashes,
    publicClient,
    pollInterval: 1,
    giveUpAfter: 50,
  });
}

test("the wait accepts the first transaction or its replacement, whichever is mined", async () => {
  assert.equal((await waitFor("0x1")).transactionHash, "0x1");
  assert.equal((await waitFor("0x2")).transactionHash, "0x2");
});

test("RPC errors do not end the wait, but it gives up in the end", async () => {
  assert.equal((await waitFor("0x1", { failFirst: 5 })).transactionHash, "0x1");
  assert.equal(await waitFor("0x3"), undefined);
});

test("a page that slept past the deadline asks once more before giving up", async () => {
  let asked = 0;
  const receipt = await waitForSentTransaction()({
    getHashes: () => ["0x1"],
    publicClient: {
      getTransactionReceipt: async () => {
        if (++asked === 1) throw new Error("no receipt");
        return { status: "success", transactionHash: "0x1" };
      },
    },
    pollInterval: 30,
    giveUpAfter: 1,
  });
  assert.equal(receipt.transactionHash, "0x1");
});

test("a rejected request can be tried again", async () => {
  const sent = await withdraw(10n, { walletRejects: true });
  assert.equal(sent.statuses.at(-1), "initial");
  assert.equal(sent.toasts, 1);
});
