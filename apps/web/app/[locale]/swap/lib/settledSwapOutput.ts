import { Log, parseEventLogs } from "viem";

import { POOL_ABI } from "@/config/abis/pool";

/**
 * What a confirmed swap paid out, read from the pool's Swap event. The pool reports the
 * amount that left it as the negative one of the pair. Null when the receipt does not hold
 * exactly one Swap event, as with a conversion.
 */
export function settledSwapOutput(logs: Log[] | undefined): bigint | null {
  const swaps = parseEventLogs({ abi: POOL_ABI, eventName: "Swap", logs: logs ?? [] });
  if (swaps.length !== 1) return null;

  const { amount0, amount1 } = swaps[0].args;
  const paidOut = amount0 < amount1 ? amount0 : amount1;
  return paidOut < BigInt(0) ? -paidOut : null;
}
