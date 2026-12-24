import type { Hex } from "viem";

import { decodeProposal, encodeProposal, type Proposal } from "./link";
import { hashTx } from "./safe";

const KEY = "dex223-safe:v1";
const LIMIT = 100;

interface Row {
  payload: string;
  sent?: Hex;
}

export interface Saved {
  id: Hex;
  proposal: Proposal;
  /** Transaction hash, if this browser sent the execution. */
  sent?: Hex;
}

const idOf = (proposal: Proposal) => hashTx(proposal.tx).safeTx;

/** False when the browser blocks storage or it is full, so nothing here will be remembered. */
export function storageWorks(): boolean {
  try {
    localStorage.setItem(`${KEY}:test`, "1");
    localStorage.removeItem(`${KEY}:test`);
    return true;
  } catch {
    return false;
  }
}

/** Saved rows get the same strict parsing as a link: storage is not trusted either. */
export function loadAll(): Saved[] {
  let rows: unknown;
  try {
    rows = JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row: Partial<Row> | null) => {
    const proposal = typeof row?.payload === "string" ? decodeProposal(row.payload) : null;
    if (!proposal) return [];
    const sent = typeof row?.sent === "string" && /^0x[0-9a-f]{64}$/i.test(row.sent);
    return [{ id: idOf(proposal), proposal, ...(sent && { sent: row.sent as Hex }) }];
  });
}

const write = (all: Saved[]) => {
  const rows: Row[] = all
    .slice(0, LIMIT)
    .map(({ proposal, sent }) => ({ payload: encodeProposal(proposal), ...(sent && { sent }) }));
  try {
    localStorage.setItem(KEY, JSON.stringify(rows));
  } catch {
    // Storage can be full or off: storageWorks() tells the owner. The link carries the signatures.
  }
};

export const find = (id: Hex) => loadAll().find((s) => s.id === id);

/** Saves a proposal, joining its signatures with the ones already stored for the same hash. */
export function save(proposal: Proposal, sent?: Hex): Saved {
  const id = idOf(proposal);
  const all = loadAll();
  const old = all.find((s) => s.id === id);
  const signatures = [...new Set([...proposal.signatures, ...(old?.proposal.signatures ?? [])])];
  const next: Saved = {
    id,
    proposal: { tx: proposal.tx, signatures },
    ...((sent ?? old?.sent) && { sent: sent ?? old?.sent }),
  };
  write([next, ...all.filter((s) => s.id !== id)]);
  return next;
}

/** Drops the sent transaction, so a canceled, replaced or failed one can be sent again. */
export const forgetSent = (id: Hex) =>
  write(loadAll().map((s) => (s.id === id ? { id: s.id, proposal: s.proposal } : s)));

export const remove = (id: Hex) => write(loadAll().filter((s) => s.id !== id));
