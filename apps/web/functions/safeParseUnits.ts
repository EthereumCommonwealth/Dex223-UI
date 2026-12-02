/**
 * Safely converts a user-typed decimal string into base token units without
 * throwing on partial/malformed input and without rounding UP when the input
 * has more fractional digits than `decimals` (e.g., switching from an
 * 18-decimal token to a 6-decimal token like USDC/USDT).
 *
 * Unlike `viem`'s `parseUnits("1.1234567", 6)` which rounds UP to `1123457n`
 * (causing over-spend / balance-check mismatches) and throws on `"."` or `"1,5"`,
 * `safeParseUnits` truncates excess fractional digits and returns `0n` on
 * empty or invalid input.
 */
export function safeParseUnits(value: string | undefined, decimals: number): bigint {
  if (!value || !Number.isInteger(decimals) || decimals < 0) {
    return 0n;
  }

  const normalized = value.trim().replace(",", ".");
  if (!normalized || !/^\d*\.?\d+$/.test(normalized)) {
    return 0n;
  }

  const [wholeRaw = "", fracRaw = ""] = normalized.split(".");
  const whole = wholeRaw || "0";

  if (decimals === 0) {
    return BigInt(whole);
  }

  const truncatedFrac = fracRaw.slice(0, decimals).padEnd(decimals, "0");
  return BigInt(whole + truncatedFrac);
}
