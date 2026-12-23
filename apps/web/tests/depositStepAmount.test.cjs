const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../functions/depositStepAmount.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const loaded = { exports: {} };
new Function("module", "exports", compiled)(loaded, loaded.exports);
const { depositStepAmount } = loaded.exports;

test("nothing deposited: the whole amount", () => {
  assert.equal(depositStepAmount(110n, 0n), 110n);
  assert.equal(depositStepAmount(110n, undefined), 110n);
});

test("part deposited: only what is missing", () => {
  assert.equal(depositStepAmount(110n, 100n), 10n);
});

test("more than enough deposited: the amount needed, not the difference", () => {
  assert.equal(depositStepAmount(10n, 100n), 10n);
  assert.equal(depositStepAmount(10n, 10n), 10n);
});
