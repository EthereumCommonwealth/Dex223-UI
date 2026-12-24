import { getAddress, type Hex, isAddress } from "viem";

import { isChainId } from "../config/chains";
import type { SafeTx } from "./safe";

/** Everything a link can carry. It has no title or description on purpose: those are never trusted. */
export interface Proposal {
  tx: SafeTx;
  signatures: Hex[];
}

const MAX_LENGTH = 24_000;
const MAX_SIGNATURES = 20;
const PREFIX = "#/p/";

const isHexBytes = (v: unknown): v is Hex =>
  typeof v === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(v);

const parseAmount = (v: unknown, bits: number): bigint | null => {
  if (typeof v !== "string" || !/^(?:0|[1-9][0-9]{0,77})$/.test(v)) return null;
  const n = BigInt(v);
  return n < 1n << BigInt(bits) ? n : null;
};

export function encodeProposal({ tx, signatures }: Proposal): string {
  const json = JSON.stringify([
    1,
    tx.chain,
    tx.safe,
    tx.to,
    tx.value.toString(),
    tx.data,
    tx.operation,
    tx.nonce.toString(),
    signatures,
  ]);
  return btoa(json).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Strict: anything unexpected makes the whole link invalid. */
export function decodeProposal(payload: string): Proposal | null {
  if (payload.length > MAX_LENGTH || !/^[A-Za-z0-9_-]+$/.test(payload)) return null;
  let parts: unknown;
  try {
    parts = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    return null;
  }
  if (!Array.isArray(parts) || parts.length !== 9) return null;
  const [version, chain, safe, to, rawValue, data, operation, rawNonce, signatures] =
    parts as unknown[];
  const value = parseAmount(rawValue, 256);
  const nonce = parseAmount(rawNonce, 64);
  if (
    version !== 1 ||
    !isChainId(chain) ||
    typeof safe !== "string" ||
    !isAddress(safe) ||
    typeof to !== "string" ||
    !isAddress(to) ||
    value === null ||
    nonce === null ||
    !isHexBytes(data) ||
    (operation !== 0 && operation !== 1) ||
    !Array.isArray(signatures) ||
    signatures.length > MAX_SIGNATURES ||
    !signatures.every((s) => isHexBytes(s) && s.length === 132)
  ) {
    return null;
  }
  return {
    tx: { chain, safe: getAddress(safe), to: getAddress(to), value, data, operation, nonce },
    signatures: signatures as Hex[],
  };
}

export const proposalHash = (proposal: Proposal) => PREFIX + encodeProposal(proposal);

/** Accepts a full link or only the part after #. Never follows the link. */
export function payloadFromInput(input: string): string | null {
  const at = input.indexOf(PREFIX);
  return at === -1 ? null : input.slice(at + PREFIX.length).trim();
}
