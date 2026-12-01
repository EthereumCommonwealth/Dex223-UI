#!/usr/bin/env node
/**
 * Generates apps/web/functions/confusablesData.ts from Unicode's confusables.txt (UTS #39,
 * https://www.unicode.org/reports/tr39/). The token trust check (functions/tokenTrust.ts,
 * lookalikeKey) folds every character a font draws like a Latin letter or digit into that letter
 * or digit, so a copy of "USDT" spelled with Cherokee, Coptic, Cyrillic or Greek letters compares
 * equal to "USDT" (bounty #168, #169).
 *
 * Usage (download the data yourself; this script never fetches anything):
 *   curl -o /tmp/uts39/confusables.txt https://www.unicode.org/Public/security/latest/confusables.txt
 *   node apps/web/scripts/generateConfusables.cjs /tmp/uts39/confusables.txt
 *
 * Rules, applied to each "source ; target" line:
 *   - Only sources that survive NFKD unchanged. The key decomposes with NFKD and drops combining
 *     marks first, so any other source never reaches the table.
 *   - The target, resolved through the table and the extra entries below, then NFKC + lowercase,
 *     must be ASCII letters only (a letter source) or digits only (a digit source). Digits and
 *     letters are never folded into each other: "0" and "O", "1" and "l", Cyrillic "З" and "3" stay
 *     different, as the trust design says.
 *   - ASCII sources are dropped except "I" -> "l" and "|" -> "l" (a sans-serif capital I is drawn
 *     like a small L). The multi-letter look-alikes "rn"/"m", "vv"/"w" and "cl"/"d" are not in this
 *     table: lookalikeKey folds those sequences after the character pass, so "m" stays "m" here.
 *   - A source whose NFKC + lowercase form already equals the target is left out (no-op).
 *   - Greek small mu is folded to "u" (it is drawn like a u with a tail); the earlier hand table had
 *     "m", which it does not resemble.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const input = process.argv[2];
if (!input) {
  console.error("usage: node generateConfusables.cjs <path to confusables.txt>");
  process.exit(1);
}
const text = fs.readFileSync(input, "utf8");
const version = (text.match(/^# Version: (.+)$/m) || [])[1];
const date = (text.match(/^# Date: (.+)$/m) || [])[1];
if (!version || !date) throw new Error("not a confusables.txt (no Version/Date header)");

const fromHex = (hex) =>
  hex
    .trim()
    .split(/\s+/)
    .map((h) => {
      if (!/^[0-9A-F]{4,6}$/.test(h)) throw new Error(`bad code point ${h}`);
      return String.fromCodePoint(parseInt(h, 16));
    })
    .join("");

/** Reviewed entries UTS #39 lacks or maps to something outside ASCII. Comparison only. */
const EXTRA = {
  // Greek and Latin small capitals UTS #39 maps to another non-ASCII prototype.
  "τ": "t", // τ -> ᴛ in UTS
  "η": "n", // η -> n + U+0329 in UTS
  "μ": "u", // μ (UTS: µ -> μ), drawn like u
  "ζ": "z",
  "Ϳ": "J",
  "Ϲ": "C",
  "ᴀ": "a",
  "ʙ": "b",
  "ᴄ": "c",
  "ᴅ": "d",
  "ᴇ": "e",
  "ʜ": "h",
  "ɪ": "i",
  "ᴊ": "j",
  "ᴋ": "k",
  "ʟ": "l",
  "ᴍ": "m",
  "ɴ": "n",
  "ᴏ": "o",
  "ᴘ": "p",
  "ʀ": "r",
  "ꜱ": "s",
  "ᴛ": "t",
  "ᴜ": "u",
  "ᴠ": "v",
  "ᴡ": "w",
  "ʏ": "y",
  "ᴢ": "z",
  "ɡ": "g",
  "ɑ": "a",
};

const ASCII_KEPT = new Set(["I", "|"]);
const isDigitChar = (ch) => /^[\p{Nd}\p{No}]$/u.test(ch) || /^[0-9]+$/.test(ch.normalize("NFKC"));

const raw = new Map();
for (const line of text.split("\n")) {
  if (!line || line.startsWith("#")) continue;
  const [src, dst] = line.split("#")[0].split(";");
  if (dst === undefined) continue;
  raw.set(fromHex(src), fromHex(dst));
}

const excluded = { asciiSource: [], digitLetter: [], notAscii: [], notNfkd: 0, noop: 0 };
const table = new Map();
for (const [src, dst] of raw) table.set(src, dst);
for (const [src, dst] of Object.entries(EXTRA)) table.set(src, dst);

/** Apply the table to every character until nothing changes. */
function resolve(value, depth = 0) {
  if (depth > 8) throw new Error(`mapping loop at ${JSON.stringify(value)}`);
  let out = "";
  for (const ch of value) out += table.get(ch) ?? ch;
  return out === value ? out : resolve(out, depth + 1);
}

const out = new Map();
for (const [src] of table) {
  const isExtra = Object.prototype.hasOwnProperty.call(EXTRA, src);
  if (/^[\x00-\x7F]$/.test(src) && !ASCII_KEPT.has(src) && !isExtra) {
    excluded.asciiSource.push(`${src} -> ${table.get(src)}`);
    continue;
  }
  if ([...src].length !== 1 || src.normalize("NFKD") !== src) {
    excluded.notNfkd += 1;
    continue;
  }
  const target = resolve(table.get(src)).normalize("NFKC").toLowerCase();
  const digit = isDigitChar(src);
  if (digit ? !/^[0-9]+$/.test(target) : !/^[a-z]+$/.test(target)) {
    if (/^[a-z0-9]+$/.test(target)) {
      excluded.digitLetter.push(`${src} U+${src.codePointAt(0).toString(16).toUpperCase()} -> ${target}`);
    } else {
      excluded.notAscii.push(src);
    }
    continue;
  }
  if (src.normalize("NFKC").toLowerCase() === target) {
    excluded.noop += 1;
    continue;
  }
  out.set(src, target);
}

const entries = [...out].sort(([a], [b]) => a.codePointAt(0) - b.codePointAt(0));
const single = entries.filter(([, t]) => t.length === 1);
const multi = entries.filter(([, t]) => t.length > 1);
const esc = (s) =>
  [...s]
    .map((ch) => {
      const cp = ch.codePointAt(0);
      if (cp >= 0x20 && cp < 0x7f && ch !== "\\" && ch !== '"') return ch;
      return cp > 0xffff ? `\\u{${cp.toString(16)}}` : `\\u${cp.toString(16).padStart(4, "0")}`;
    })
    .join("");

const ts = `/**
 * Generated by apps/web/scripts/generateConfusables.cjs. Do not edit by hand.
 *
 * Source: Unicode confusables.txt (UTS #39), Version ${version}, ${date}.
 * Copyright © Unicode, Inc. Unicode data files are licensed under the Unicode License v3,
 * https://www.unicode.org/license.txt; terms of use: https://www.unicode.org/terms_of_use.html
 *
 * Each source character is folded to the lowercase ASCII letters (or digits, for a digit) it is
 * drawn like. Used only to compare token names and symbols; displayed text never changes.
 * ${entries.length} entries: ${single.length} single-character, ${multi.length} multi-character.
 */

/** Pairs: a source character followed by its one-letter (or one-digit) target. */
export const CONFUSABLE_PAIRS =
  "${esc(single.map(([s, t]) => s + t).join(""))}";

/** Sources drawn like more than one letter, such as "m" -> "rn". */
export const CONFUSABLE_MULTI: Readonly<Record<string, string>> = {
${multi.map(([s, t]) => `  "${esc(s)}": "${t}",`).join("\n")}
};
`;

const dest = path.resolve(__dirname, "../functions/confusablesData.ts");
fs.writeFileSync(dest, ts);
console.log(
  JSON.stringify(
    {
      version,
      date,
      written: path.relative(process.cwd(), dest),
      entries: entries.length,
      single: single.length,
      multi: multi.map(([s, t]) => `${s}->${t}`),
      excludedAsciiSources: excluded.asciiSource,
      excludedDigitLetter: excluded.digitLetter.length,
      excludedDigitLetterSample: excluded.digitLetter.slice(0, 40),
      excludedNonAsciiTarget: excluded.notAscii.length,
      excludedNotNfkdStable: excluded.notNfkd,
      noop: excluded.noop,
    },
    null,
    1,
  ),
);
