import { SCALING_FACTOR } from "@/config/constants/baseFeeMultipliers";

export function addPercentsToBigInt(value: string | bigint, percent: number): bigint {
  const bigintValue = typeof value === "string" ? BigInt(value) : value;
  if (bigintValue <= 0n) {
    return bigintValue;
  }

  const pct = BigInt(Math.round(percent));
  const numerator = bigintValue * (SCALING_FACTOR + pct);

  // Round up so replacement transactions (e.g. +10% EIP-1559 speed-up/cancel)
  // always satisfy the strict >= (100 + percent)% RPC threshold even when
  // bigintValue is not divisible by SCALING_FACTOR or is < 10 wei.
  if (pct > 0n) {
    return (numerator + SCALING_FACTOR - 1n) / SCALING_FACTOR;
  }

  return numerator / SCALING_FACTOR;
}

export function add10PercentsToBigInt(value: string | bigint) {
  return addPercentsToBigInt(value, 10);
}
