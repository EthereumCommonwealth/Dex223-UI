/**
 * The connected account's on-chain history, read from the exchange subgraph, and how it is merged
 * with the transactions recorded in this browser. The wallet panel used to list only the latter, so
 * the same account looked unused in any other browser.
 *
 * This module has no runtime imports so the node tests can load it directly.
 */

/** Rows read per event list; older activity is behind the block explorer link. */
export const HISTORY_PAGE_SIZE = 100;

export type HistoryToken = {
  id: string;
  symbol: string;
  addressERC223?: string | null;
};

type SubgraphEvent = {
  timestamp: string;
  logIndex?: string | null;
  token0: HistoryToken;
  token1: HistoryToken;
  amount0: string;
  amount1: string;
};

type SubgraphCollect = Pick<SubgraphEvent, "logIndex" | "amount0" | "amount1"> & {
  pool: { token0: HistoryToken; token1: HistoryToken };
};

export type AccountHistoryData = {
  swaps: (SubgraphEvent & Pick<Swap, "recipient" | "pool"> & { transaction: { id: string } })[];
  mints: (SubgraphEvent & { transaction: { id: string } })[];
  // `amount` is the liquidity burned. Collecting fees burns 0 to update them first, and that burn is
  // the only event that ties a fee collection to the account (Collect has no `origin`).
  burns: (SubgraphEvent & {
    amount: string;
    transaction: { id: string; collects: SubgraphCollect[] };
  })[];
};

export type AccountHistoryKind = "swap" | "add" | "remove" | "collect";

export type AccountHistoryRow = {
  kind: AccountHistoryKind;
  hash: string;
  timestamp: number;
  // For a swap, token0 is what the account paid and token1 what it received.
  token0: HistoryToken;
  token1: HistoryToken;
  amount0: string;
  amount1: string;
};

type Movement = Pick<SubgraphEvent, "logIndex" | "token0" | "token1" | "amount0" | "amount1">;
type Swap = Movement & { recipient: string; pool: { id: string } };

const byLogIndex = (a: Movement, b: Movement) => Number(a.logIndex ?? 0) - Number(b.logIndex ?? 0);

/** One event keeps its exact amounts; several events in the same pair are added up. */
function sumPair(events: Movement[]) {
  const [first] = events;
  const samePair = events.filter(
    (e) => e.token0.id === first.token0.id && e.token1.id === first.token1.id,
  );
  const sum = (key: "amount0" | "amount1") =>
    samePair.length === 1
      ? first[key]
      : String(samePair.reduce((total, e) => total + Number(e[key]), 0));

  return {
    token0: first.token0,
    token1: first.token1,
    amount0: sum("amount0"),
    amount1: sum("amount1"),
  };
}

/**
 * What went in and what came out of the swaps of one transaction. A route through several pools
 * emits one event per pool; the tokens in between are both received and paid, so they are dropped.
 *
 * Undefined when it is not a swap of the account's own: closing or liquidating a margin position
 * also swaps in the account's transaction, but pays the margin module. Sales of unrelated tokens in
 * one transaction are left out too, since one "paid and received" pair would be a made-up trade.
 */
function swapEnds(swaps: Swap[], ownRecipients: readonly string[]) {
  const legs = [...swaps].sort(byLogIndex).map((s) => {
    // Pool amounts: positive is paid into the pool, negative is paid out of it.
    const zeroIn = Number(s.amount0) > 0 || Number(s.amount1) < 0;
    const side0 = { token: s.token0, amount: s.amount0.replace("-", "") };
    const side1 = { token: s.token1, amount: s.amount1.replace("-", "") };
    // Selling an ERC-223 token for ether pays the pool itself, which unwraps it for the account.
    const recipient = s.recipient.toLowerCase();
    const isOwn = ownRecipients.includes(recipient) || recipient === s.pool.id.toLowerCase();
    return zeroIn ? { paid: side0, got: side1, isOwn } : { paid: side1, got: side0, isOwn };
  });
  const paidIds = new Set(legs.map((l) => l.paid.token.id));
  const gotIds = new Set(legs.map((l) => l.got.token.id));
  const isSingle = (ids: Set<string>, others: Set<string>) =>
    [...ids].filter((id) => !others.has(id)).length <= 1;
  if (!isSingle(paidIds, gotIds) || !isSingle(gotIds, paidIds)) return undefined;

  const tokenIn = (legs.find((l) => !gotIds.has(l.paid.token.id)) ?? legs[0]).paid.token;
  const tokenOut = (
    [...legs].reverse().find((l) => !paidIds.has(l.got.token.id)) ?? legs[legs.length - 1]
  ).got.token;
  const paysAccount = legs.filter((l) => l.got.token.id === tokenOut.id).every((l) => l.isOwn);
  if (!paysAccount) return undefined;

  const total = (sides: { token: HistoryToken; amount: string }[], token: HistoryToken) => {
    const matching = sides.filter((s) => s.token.id === token.id);
    return matching.length === 1
      ? matching[0].amount
      : String(matching.reduce((sum, s) => sum + Number(s.amount), 0));
  };

  return {
    token0: tokenIn,
    token1: tokenOut,
    amount0: total(
      legs.map((l) => l.paid),
      tokenIn,
    ),
    amount1: total(
      legs.map((l) => l.got),
      tokenOut,
    ),
  };
}

/**
 * One row per transaction, newest first. `truncated` is true when the account has older activity
 * than what was read, and `hasUnlisted` when swaps were left out (see swapEnds).
 *
 * The three lists are read separately, so a full one says nothing about what happened before its
 * last row: rows from before that point are left out instead of showing, say, old deposits with the
 * swaps between them missing.
 *
 * `ownRecipients` are the lowercased addresses a swap of the account pays out to: the account, and
 * the router, which receives wrapped ether to unwrap it for the account.
 */
export function accountHistoryRows(
  data: AccountHistoryData,
  ownRecipients: readonly string[],
  pageSize: number = HISTORY_PAGE_SIZE,
): { rows: AccountHistoryRow[]; truncated: boolean; hasUnlisted: boolean } {
  type Group = {
    timestamp: number;
    swaps: Swap[];
    mints: Movement[];
    burns: Movement[];
    collects: Movement[];
  };
  const groups = new Map<string, Group>();
  const group = (hash: string, timestamp: string) => {
    let g = groups.get(hash);
    if (!g) {
      g = { timestamp: Number(timestamp), swaps: [], mints: [], burns: [], collects: [] };
      groups.set(hash, g);
    }
    return g;
  };

  data.swaps.forEach((e) => group(e.transaction.id, e.timestamp).swaps.push(e));
  data.mints.forEach((e) => group(e.transaction.id, e.timestamp).mints.push(e));
  data.burns.forEach((e) => {
    const g = group(e.transaction.id, e.timestamp);
    if (Number(e.amount) > 0) g.burns.push(e);
    g.collects = e.transaction.collects.map(({ pool, ...c }) => ({
      ...c,
      token0: pool.token0,
      token1: pool.token1,
    }));
  });

  const rows: AccountHistoryRow[] = [];
  let hasUnlisted = false;
  groups.forEach((g, hash) => {
    const base = { hash, timestamp: g.timestamp };
    if (g.mints.length) rows.push({ ...base, kind: "add", ...sumPair(g.mints) });
    else if (g.burns.length) rows.push({ ...base, kind: "remove", ...sumPair(g.burns) });
    else if (g.swaps.length) {
      const ends = swapEnds(g.swaps, ownRecipients);
      if (ends) rows.push({ ...base, kind: "swap", ...ends });
      else hasUnlisted = true;
    } else if (g.collects.length) rows.push({ ...base, kind: "collect", ...sumPair(g.collects) });
  });
  rows.sort((a, b) => b.timestamp - a.timestamp);

  const fullLists = [data.swaps, data.mints, data.burns].filter((l) => l.length >= pageSize);
  if (!fullLists.length) return { rows, truncated: false, hasUnlisted };

  const readBackTo = Math.max(
    ...fullLists.map((l) => Math.min(...l.map((e) => Number(e.timestamp)))),
  );
  // The oldest transaction of a full list may itself be cut in half, so it is left out too. When that
  // leaves nothing (the newest activity is all unlisted, or happened at once), older rows with a gap
  // before them are better than an account that looks unused.
  const complete = rows.filter((r) => r.timestamp > readBackTo);
  return { rows: complete.length ? complete : rows, truncated: true, hasUnlisted };
}

type MergeableRow = { id: string; hash: string; timestamp?: number };

/**
 * This browser's records and the on-chain rows as one list, newest first, one row per hash. The
 * browser's record wins because it knows more (an approval, a conversion, a margin swap); it takes
 * the block time and, through `confirm`, the outcome the chain already knows.
 *
 * Speed Up and Cancel replace a record's hash as soon as the replacement is sent, and `id` keeps the
 * original hash. When the original is mined after all, it is found by `id`.
 *
 * Records made before timestamps were stored keep their place next to their neighbors; with nothing
 * to place them by, they stay on top as they were.
 */
export function mergeAccountHistory<T extends MergeableRow>(
  recorded: readonly T[],
  onChain: readonly (T & { timestamp: number })[],
  confirm: (record: T, chainRow: T) => T = (record) => record,
): T[] {
  const chainByHash = new Map(onChain.map((r) => [r.hash.toLowerCase(), r]));
  const matched = new Set<string>();

  const records = recorded.map((record) => {
    const chainRow =
      chainByHash.get(record.hash.toLowerCase()) ?? chainByHash.get(record.id.toLowerCase());
    if (!chainRow) return record;
    matched.add(chainRow.hash.toLowerCase());
    return { ...confirm(record, chainRow), timestamp: chainRow.timestamp };
  });

  // `recorded` is newest first: an undated record happened no earlier than the next dated one.
  const times: number[] = new Array(records.length);
  let older: number | undefined;
  for (let i = records.length - 1; i >= 0; i--) {
    older = records[i].timestamp ?? older;
    times[i] = older ?? NaN;
  }
  let newer = Infinity;
  const placed = records.map((row, i) => {
    // Undated records at the old end have no older neighbor; they follow the newer one.
    if (!Number.isNaN(times[i])) newer = times[i];
    return { row, time: newer };
  });

  const rest = onChain
    .filter((r) => !matched.has(r.hash.toLowerCase()))
    .map((row) => ({ row: row as T, time: row.timestamp }));

  return [...placed, ...rest]
    .sort((a, b) => (a.time === b.time ? 0 : b.time - a.time))
    .map(({ row }) => row);
}
