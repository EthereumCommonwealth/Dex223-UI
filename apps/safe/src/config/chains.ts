import type { ChainId } from "./network";

export const CHAINS: Record<ChainId, { name: string; explorer: string }> = {
  1: { name: "Ethereum", explorer: "https://etherscan.io" },
  11155111: { name: "Sepolia", explorer: "https://sepolia.etherscan.io" },
};

export const isChainId = (value: unknown): value is ChainId => value === 1 || value === 11155111;
