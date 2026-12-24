import type { Address } from "viem";

export type ChainId = 1 | 11155111;

/** A Safe this app accepts. Signing is off on a network until its Safe is published here. */
export interface Pin {
  address: Address;
  threshold: number;
  owners: { name: string; address: Address }[];
  /**
   * Owners, in order, and threshold the Safe was created with. Never edit these, also not after an
   * owner changes: they decide the address, which proves that nothing was hidden in its setup.
   */
  created: { owners: readonly Address[]; threshold: number };
}

/**
 * The protocol Safe on each network. Publish a new Safe, or a changed owner list, by pull request:
 * the app compares this list with the chain and refuses to sign when they differ.
 */
export const PINS: Record<ChainId, Pin | null> = {
  1: null,
  11155111: null,
};

/** The four owners, in the order used to create the Safe (the order decides its address). */
export const OWNER_NAMES = ["Randall", "Dexaran", "Dario", "Tio"] as const;
export const THRESHOLD = 3;

/**
 * Nodes run by separate companies. Every answer has to come from at least two of them, and all the
 * answers received have to be identical. vercel.json allows the browser to contact only these.
 */
export const NODES: Record<ChainId, readonly string[]> = {
  1: [
    "https://ethereum-rpc.publicnode.com",
    "https://eth.drpc.org",
    "https://gateway.tenderly.co/public/mainnet",
  ],
  11155111: [
    "https://ethereum-sepolia-rpc.publicnode.com",
    "https://sepolia.drpc.org",
    "https://sepolia.gateway.tenderly.co",
  ],
};
