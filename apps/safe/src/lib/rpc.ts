import {
  type Abi,
  type Address,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type ContractFunctionReturnType,
  decodeAbiParameters,
  decodeFunctionResult,
  encodeFunctionData,
  type EncodeFunctionDataParameters,
  type Hex,
} from "viem";

import { type ChainId, NODES } from "../config/network";

const TIMEOUT_MS = 10_000;
const RETRY_MS = 1_500;
const ATTEMPTS = 3;
const NEEDED = 2;

export class NodesError extends Error {
  constructor(public readonly reason: "unreachable" | "disagree") {
    super(reason === "disagree" ? "The nodes gave different answers." : "Too few nodes answered.");
    this.name = "NodesError";
  }
}

/** The contract refused the call. That is an answer, not a node failure. */
export class RevertError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = "RevertError";
  }
}

type Answer = { kind: "value"; value: unknown } | { kind: "revert"; data: Hex | null };

/**
 * Ways a node says that the call itself failed. Only an answer about this call counts here: anything
 * else is node trouble. Nodes word these differently and often without "revert": a USDT transfer
 * above the balance comes back as "EVM error: InvalidFEOpcode".
 */
const CALL_FAILED =
  /revert|insufficient (funds|balance)|out of gas|invalid opcode|invalid jump|stack (under|over)flow|EVM error/i;

const isHex = (v: unknown): v is Hex => typeof v === "string" && /^0x[0-9a-fA-F]*$/.test(v);

async function ask(url: string, method: string, params: unknown[]): Promise<Answer> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    credentials: "omit",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = (await response.json()) as {
    result?: unknown;
    error?: { code?: number; message?: string; data?: unknown };
  };
  if (body.error) {
    const { code, message = "", data } = body.error;
    if (method === "eth_call" && (code === 3 || CALL_FAILED.test(message))) {
      return { kind: "revert", data: isHex(data) ? data : null };
    }
    throw new Error(`Node error ${code ?? ""}`);
  }
  if (!("result" in body)) throw new Error("Node sent no result");
  return { kind: "value", value: body.result };
}

/** Hex answers differ only in case between nodes; storage words can also lose their leading zeros. */
const normalize = (method: string, value: unknown): unknown => {
  if (!isHex(value)) return value;
  const lower = value.toLowerCase();
  return method === "eth_getStorageAt" ? `0x${lower.slice(2).padStart(64, "0")}` : lower;
};

/** What has to be identical between nodes. A revert has to be a revert everywhere. */
const fingerprint = (answer: Answer) =>
  answer.kind === "revert" ? "revert" : `value:${JSON.stringify(answer.value)}`;

function revertReason(data: Hex | null): string {
  if (data?.startsWith("0x08c379a0")) {
    try {
      const [text] = decodeAbiParameters([{ type: "string" }], `0x${data.slice(10)}`);
      return text.replace(/[^\x20-\x7e]/g, "").slice(0, 120) || "no reason given";
    } catch {
      return "no reason given";
    }
  }
  return "no reason given";
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One question to every node. Resolves only when at least two answered and all answers match.
 * Nodes can be a block apart, so a mismatch is asked again before it is reported.
 */
export async function agree<T = unknown>(
  chain: ChainId,
  method: string,
  params: unknown[],
): Promise<T> {
  // A different answer matters more than a missing one, so it is not overwritten by a later timeout.
  let disagreed = false;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt > 0) await wait(RETRY_MS);
    const settled = await Promise.allSettled(NODES[chain].map((url) => ask(url, method, params)));
    const answers = settled.flatMap((s) =>
      s.status === "fulfilled"
        ? [
            s.value.kind === "value"
              ? { ...s.value, value: normalize(method, s.value.value) }
              : s.value,
          ]
        : [],
    );
    const first = answers[0];
    if (!first || answers.length < NEEDED) continue;
    if (answers.some((a) => fingerprint(a) !== fingerprint(first))) {
      disagreed = true;
      continue;
    }
    if (first.kind === "revert") throw new RevertError(revertReason(first.data));
    return first.value as T;
  }
  throw new NodesError(disagreed ? "disagree" : "unreachable");
}

export interface Call {
  from?: Address;
  to: Address;
  value?: bigint;
  data: Hex;
}

export const call = (chain: ChainId, { from, to, value, data }: Call): Promise<Hex> =>
  agree<Hex>(chain, "eth_call", [
    { ...(from && { from }), to, ...(value ? { value: `0x${value.toString(16)}` } : {}), data },
    "latest",
  ]);

export async function read<
  const abi extends Abi,
  name extends ContractFunctionName<abi, "view" | "pure">,
  const args extends ContractFunctionArgs<abi, "view" | "pure", name>,
>(
  chain: ChainId,
  address: Address,
  abi: abi,
  functionName: name,
  args?: args,
): Promise<ContractFunctionReturnType<abi, "view" | "pure", name, args>> {
  const data = encodeFunctionData({ abi, functionName, args } as EncodeFunctionDataParameters);
  const result = await call(chain, { to: address, data });
  return decodeFunctionResult({
    abi: abi as Abi,
    functionName: functionName as string,
    data: result,
  }) as ContractFunctionReturnType<abi, "view" | "pure", name, args>;
}

export const getCode = (chain: ChainId, address: Address) =>
  agree<Hex>(chain, "eth_getCode", [address, "latest"]);

export const getSlot = (chain: ChainId, address: Address, slot: Hex) =>
  agree<Hex>(chain, "eth_getStorageAt", [address, slot, "latest"]);

export const getBalance = async (chain: ChainId, address: Address) =>
  BigInt(await agree<Hex>(chain, "eth_getBalance", [address, "latest"]));

export interface Receipt {
  status: Hex;
  blockNumber: Hex;
  transactionHash: Hex;
  logs: { address: Address; topics: Hex[]; data: Hex }[];
}

/**
 * Null while the transaction is not final on two nodes. Throws when too few nodes answer at all.
 * Only the fields the app uses, so extra fields one node adds do not look like a disagreement.
 */
export async function getReceipt(chain: ChainId, hash: Hex): Promise<Receipt | null> {
  const settled = await Promise.allSettled(
    NODES[chain].map((url) => ask(url, "eth_getTransactionReceipt", [hash])),
  );
  if (settled.filter((s) => s.status === "fulfilled").length < NEEDED) {
    throw new NodesError("unreachable");
  }
  const receipts = settled.flatMap((s) => {
    if (s.status !== "fulfilled" || s.value.kind !== "value" || !s.value.value) return [];
    const r = s.value.value as Receipt;
    const slim: Receipt = {
      status: r.status,
      blockNumber: r.blockNumber,
      transactionHash: r.transactionHash.toLowerCase() as Hex,
      logs: r.logs.map((l) => ({
        address: l.address.toLowerCase() as Address,
        topics: l.topics.map((t) => t.toLowerCase() as Hex),
        data: l.data.toLowerCase() as Hex,
      })),
    };
    return [slim];
  });
  const first = receipts[0];
  if (!first || receipts.length < NEEDED) return null;
  // Blocks can still be reorganized in the first seconds: treat a mismatch as not final yet.
  return receipts.every((r) => JSON.stringify(r) === JSON.stringify(first)) ? first : null;
}
