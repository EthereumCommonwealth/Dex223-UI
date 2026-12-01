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

  assert.equal(normalizeListingName(cyrillic.name), normalizeListingName(CORE_LISTING.name));
  assert.equal(normalizeListingName(greek.name), normalizeListingName(CORE_LISTING.name));
  assert.ok(listingNameKeys(trademark.name).includes(normalizeListingName(CORE_LISTING.name)));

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

// Full Unicode confusables (UTS #39), multi-letter look-alikes and search (#168, #169 follow-up).
const { filterTokens } = load("searchTokens");
const { sortByTrust, lookalikeGroups } = load("tokenTrustSearch");

const OM = token(10, "Mantra", "Om");
const MNT = token(11, "Mantle", "MNT");
const WETH = token(12, "Wrapped Ether", "WETH");
const LINK = token(13, "Chainlink", "LINK");
const wideDefault = () => list(`default-${CHAIN}`, [D223, USDC, USDT, OM, MNT, WETH, LINK]);

// [name, symbol, official it copies]. The symbol or the name is changed, never both, so each case
// shows one way a copy can pass for the official token.
const MORE_COPIES = {
  "Cherokee symbol (UᏚᎠᎢ)": ["Tether USD", "UᏚᎠᎢ", USDT],
  "Cherokee name (ᎢᎬᎢᎻᎬᏒ USD)": ["ᎢᎬᎢᎻᎬᏒ USD", "TTH", USDT],
  "Coptic name (Dex223 ⲦⲞⲔen)": ["Dex223 ⲦⲞⲔen", "DXT", D223],
  "rn drawn like m (Orn)": ["Mantra", "Orn", OM],
  "rn drawn like m (rnNT)": ["Mantle", "rnNT", MNT],
  "vv drawn like w (VVETH)": ["Wrapped Ether", "VVETH", WETH],
  "cl drawn like d (USclC)": ["USD Coin", "USclC", USDC],
  "cl drawn like d (cl223)": ["Dex223 Token", "cl223", D223],
  "dot below (USDṬ)": ["Tether USD", "USDṬ", USDT],
  "lowercase copy (link)": ["Chainlink", "link", LINK],
  "Ukrainian i and script l (ℓіnk)": ["Chainlink", "ℓіnk", LINK],
};

for (const [label, [name, symbol, official]] of Object.entries(MORE_COPIES)) {
  test(`${label}: a Lookalike of ${official.symbol}, also with a Core listing`, () => {
    const copy = token(300, name, symbol);
    const free = trust(copy, [wideDefault()]);
    assert.equal(free.reason, "lookalike", label);
    assert.equal(free.official.address0, official.address0, label);

    const core = trust(copy, [wideDefault(), coreList([copy])]);
    assert.equal(core.reason, "lookalike", label);
    assert.equal(swapNeedsAcknowledgement(core), true);
  });
}

test("official tokens never become lookalikes of each other", () => {
  const officials = wideDefault().list.tokens;
  for (const a of officials) {
    assert.equal(trust(a, [wideDefault()]).reason, "official", a.symbol);
    for (const b of officials) {
      if (a === b) continue;
      for (const x of [a.name, a.symbol]) {
        for (const y of [b.name, b.symbol]) {
          assert.notEqual(lookalikeKey(x), lookalikeKey(y), `${x} vs ${y}`);
        }
      }
    }
  }
});

test("real tokens in Cherokee, Coptic and other scripts that copy nothing are not Lookalikes", () => {
  for (const [name, symbol] of [
    ["ᏣᎳᎩ", "ᏣᎳᎩ"], // "Tsalagi", Cherokee
    ["ⲘⲈⲦⲢⲈⲘⲚⲔⲎⲘⲈ", "ⲔⲎⲘⲈ"], // Coptic
    ["Рубль", "РУБ"],
    ["Mint Token", "MINT"], // has "m", "in", "nt", but copies no official name or symbol
    ["Weld", "WELD"],
  ]) {
    const t = token(400, name, symbol);
    assert.equal(trust(t, [wideDefault()]).reason, "unverified", name);
  }
});

test("search for an official symbol also lists its look-alike copies, last and with a warning", () => {
  const withTrust = (t, lists) => ({ ...t, isToken: true, isNative: false, trust: trust(t, lists) });
  const copy = token(500, "Tether USD", "UᏚᎠᎢ");
  const cyrillic = token(501, "Tether USD", "UЅDТ");
  const lists = [defaultList()];
  const tokens = [copy, USDC, cyrillic, USDT, D223].map((t) => withTrust(t, lists));

  const found = filterTokens("USDT", tokens);
  // The genuine prefix match first, then the copies that match once look-alikes are folded.
  assert.deepEqual(
    found.map((t) => t.symbol),
    ["USDT", "UᏚᎠᎢ", "UЅDТ"],
  );

  const shown = sortByTrust(found);
  assert.equal(shown[0].symbol, "USDT");
  assert.deepEqual(
    shown.slice(1).map((t) => t.trust.reason),
    ["lookalike", "lookalike"],
  );
  assert.deepEqual(
    lookalikeGroups(shown).map((g) => [g.official.symbol, g.count]),
    [["USDT", 3]],
  );

  // Genuine matches keep their order and come first. "USD" matches every row by its name ("Tether
  // USD", "USD Coin"), so the order is the input order; a copy whose name and symbol only match once
  // folded comes after them.
  const nameless = withTrust(token(502, "Tеthеr", "UЅD"), lists);
  assert.deepEqual(
    filterTokens("USD", [nameless, ...tokens]).map((t) => t.symbol),
    ["UᏚᎠᎢ", "USDC", "UЅDТ", "USDT", "UЅD"],
  );
  // A search that folds to nothing adds nothing.
  assert.deepEqual(filterTokens("⠀", tokens), []);
});
