// Homoglyphs and blank glyphs in token names and symbols (bounty #168, #169): a copy of USDT spelled
// with Cyrillic or Greek letters, padded with U+2800 BRAILLE PATTERN BLANK or a Hangul filler, or
// split by a narrow space is drawn like "USDT", so it is a Lookalike, also with a Core listing.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

function load(name) {
  const file = path.resolve(__dirname, `../functions/${name}.ts`);
  const mod = { exports: {} };
  const localRequire = (spec) => (spec.startsWith("./") ? load(spec.slice(2)) : require(spec));
  new Function(
    "module",
    "exports",
    "require",
    ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText,
  )(mod, mod.exports, localRequire);
  return mod.exports;
}
const { getTokenTrust, lookalikeKey, swapNeedsAcknowledgement, toLatinSkeleton } =
  load("tokenTrust");
const { listingNameKeys, normalizeListingName, orderListingContracts } = load("listingContracts");

const CHAIN = 11155111;
const CORE = "0x6BB287ab1a02Aa8Bb43Ed98D3Bb1DE824E062b35";

const addr = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const token = (n, name, symbol) => ({ address0: addr(n), address1: addr(n + 1000), name, symbol });

const D223 = token(1, "Dex223 Token", "D223");
const USDC = token(2, "USD Coin", "USDC");
const USDT = token(3, "Tether USD", "USDT");

const list = (id, tokens, extra = {}) => ({ id, enabled: true, list: { tokens }, ...extra });
const defaultList = () => list(`default-${CHAIN}`, [D223, USDC, USDT]);
const coreList = (tokens) =>
  list(`core-autolisting-${CHAIN}`, tokens, { autoListingContract: CORE.toLowerCase() });
const trust = (t, lists) => getTokenTrust(t, lists, CHAIN, CORE);

// Every one of these is drawn like "USDT" / "Tether USD" in the app's font.
const COPIES = {
  "Cyrillic S and T (UЅDТ)": ["Tether USD", "UЅDТ"],
  "all Cyrillic look-alikes (ТЕТНЕR)": ["ТЕТНЕR USD", "USDT"],
  "Greek capitals (ΤΕΤΗΕR)": ["ΤΕΤΗΕR USD", "USDΤ"],
  "Cyrillic small e in the name": ["Tеthеr USD", "USDT"],
  "Armenian O in USD": ["Tether USՕ", "USDT"],
  "U+2800 padding": ["Tether USD⠀", "USDT⠀"],
  "Hangul filler inside": ["Tetherㅤ USD", "USㅤDT"],
  "narrow space inside (U+200A)": ["Tether USD", "US DT"],
  "thin space inside (U+2009)": ["Tether USD", "USD T"],
  "control character": ["Tether USD", "USDT\u0007"],
};

test("the lookalike key folds homoglyphs, blanks and inner spaces", () => {
  assert.equal(lookalikeKey("UЅDТ"), "usdt");
  assert.equal(lookalikeKey("USDΤ"), "usdt");
  assert.equal(lookalikeKey("USDT⠀"), "usdt");
  assert.equal(lookalikeKey("USㅤDT"), "usdt");
  assert.equal(lookalikeKey("US DT"), "usdt");
  assert.equal(lookalikeKey("Tether USD"), "tetherusd");
  assert.equal(lookalikeKey("ТЕТНЕR USD"), "tetherusd");
  // Lowercase forms of a capital look-alike fold too (comparison is case-insensitive).
  assert.equal(lookalikeKey("тетнеr usd"), "tetherusd");
  assert.equal(lookalikeKey("⠀ㅤ"), "");
  // Digits and letters stay apart: "0" is not "O".
  assert.notEqual(lookalikeKey("USD0"), lookalikeKey("USDO"));
  // Displayed text is never changed: toLatinSkeleton is only used for keys.
  assert.equal(toLatinSkeleton("plain USDT"), "plain USDT");
});

for (const [label, [name, symbol]] of Object.entries(COPIES)) {
  test(`${label}: a Lookalike on the free list and on the Core list`, () => {
    const copy = token(100, name, symbol);
    const free = trust(copy, [defaultList()]);
    assert.equal(free.reason, "lookalike", `${label} free`);
    assert.equal(free.level, "low");

    const core = trust(copy, [defaultList(), coreList([copy])]);
    assert.equal(core.reason, "lookalike", `${label} core`);
    assert.equal(swapNeedsAcknowledgement(core), true);
  });
}

test("a real token in another script that does not look like an official one is not a Lookalike", () => {
  // "Рубль" / "РУБ": Cyrillic, drawn nothing like any default-list token.
  const ruble = token(200, "Рубль", "РУБ");
  assert.equal(trust(ruble, [defaultList()]).reason, "unverified");
  assert.equal(trust(ruble, [defaultList(), coreList([ruble])]).reason, "core");

  // "Ελληνικό" / "ΕΛΛ": Greek, no match either.
  const greek = token(201, "Ελληνικό", "ΕΛΛ");
  assert.equal(trust(greek, [defaultList()]).reason, "unverified");

  // A Latin token with a different symbol stays as it was.
  const other = token(202, "Wrapped Bitcoin", "WBTC");
  assert.equal(trust(other, [defaultList(), coreList([other])]).reason, "core");
});

test("listing names: homoglyphs, U+2800 and a trademark sign do not hide an impostor", () => {
  const CORE_LISTING = { id: CORE.toLowerCase(), name: "Dex223 Core Autolisting" };
  const cyrillic = { id: addr(1), name: "Dеx223 Cоrе Autоlisting" };
  const greek = { id: addr(2), name: "Dex223 CΟRE Autolisting" };
  const braille = { id: addr(3), name: "Dex223 Core Autolisting⠀" };
  const trademark = { id: addr(4), name: "Dex223 Core Autolisting™" };
  const thirdParty = { id: addr(5), name: "Community Gaming List" };

  assert.equal(normalizeListingName(cyrillic.name), "dex223coreautolisting");
  assert.equal(normalizeListingName(greek.name), "dex223coreautolisting");
  assert.ok(listingNameKeys(trademark.name).includes("dex223coreautolisting"));

  const shown = orderListingContracts(
    [CORE_LISTING.id],
    [CORE_LISTING],
    [cyrillic, greek, braille, trademark, thirdParty],
  );
  assert.deepEqual(
    shown.map((listing) => listing.id),
    [CORE_LISTING.id, thirdParty.id],
  );
});
