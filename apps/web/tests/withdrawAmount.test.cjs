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

async function withdraw(typed) {
  const sent = {};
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
      waitForTransactionReceipt: async () => ({ status: "success" }),
    },
    walletClient: { writeContract: async (p) => ((sent.written = p.args), "0xhash") },
    customGasLimit: undefined,
    gasSettings: {},
    gasModel: 0,
    setStatus: () => {},
    setHash: () => {},
    setRefreshDepositsTrigger: () => {},
    addRecentTransaction: (tx) => (sent.recent = tx),
    addToast: (message) => assert.fail(message),
    getTransactionWithRetries: async () => ({ nonce: 1 }),
    stringifyObject: (o) => o,
    getAbiItem: () => ({}),
    formatUnits: (v) => v.toString(),
    AllowanceStatus: {},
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

test("zero never turns into the whole deposit", async () => {
  const sent = await withdraw(0n);
  assert.deepEqual(sent.written, [TOKEN, USER, 0n]);
});
