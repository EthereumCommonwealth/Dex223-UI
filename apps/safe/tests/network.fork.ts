// Network list for the local copy of Sepolia that the tests use. It never reaches dist/.
import { type Hex, keccak256, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import type { ChainId, Pin } from "../src/config/network";

export type { ChainId, Pin };

/** Public throwaway keys. */
export const testKey = (n: number): Hex => keccak256(toHex(`dex223 safe test key ${n}`));

export const OWNER_NAMES = ["Randall", "Dexaran", "Dario", "Tio"] as const;
export const THRESHOLD = 3;

const owners = OWNER_NAMES.map((name, i) => ({
  name,
  address: privateKeyToAccount(testKey(i + 1)).address,
}));

export const PINS: Record<ChainId, Pin | null> = {
  1: null,
  11155111: {
    address: "0xbC500B7741348B324e7F6fB3d78D7826392D3511",
    threshold: THRESHOLD,
    owners,
    created: { owners: owners.map((o) => o.address), threshold: THRESHOLD },
  },
};

const PORT = 18545;
const LOCAL = [`http://127.0.0.1:${PORT}/?node=a`, `http://127.0.0.1:${PORT}/?node=b`];
export const NODES: Record<ChainId, readonly string[]> = { 1: LOCAL, 11155111: LOCAL };
