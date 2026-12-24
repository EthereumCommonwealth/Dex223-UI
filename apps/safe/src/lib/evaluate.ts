import { formatEther, isAddressEqual } from "viem";

import { type ChainId, PINS } from "../config/network";
import { type Blocked, type Description, explain } from "./describe";
import type { Proposal } from "./link";
import { call, NodesError, RevertError } from "./rpc";
import {
  type Check,
  type Hashes,
  hashOnChain,
  hashTx,
  inspectSafe,
  type OwnerSignature,
  type SafeState,
  verifySignatures,
} from "./safe";

export const pinnedSafe = (chain: ChainId) => {
  const pin = PINS[chain];
  return pin ? inspectSafe(chain, pin.address, pin) : Promise.resolve(null);
};

export type Evaluation =
  | { kind: "no-safe" }
  | { kind: "other-safe" }
  /** The Safe itself fails its checks. That says nothing about the proposal. */
  | { kind: "safe-problem"; safe: SafeState; used: boolean }
  | {
      kind: "ready";
      proposal: Proposal;
      safe: SafeState;
      hashes: Hashes;
      description: Description | null;
      blocked: Blocked | null;
      now: string | null;
      signatures: OwnerSignature[];
      dropped: number;
      checks: Check[];
      used: boolean;
      isNext: boolean;
      canSign: boolean;
      canExecute: boolean;
    };

export type Ready = Extract<Evaluation, { kind: "ready" }>;

/** Everything on the page that an owner judges and the chain can change. */
const judged = ({ now, checks }: Ready) =>
  JSON.stringify([now, checks.filter((c) => c.state !== "pass")]);

/** False when an owner would be agreeing to something other than what they read. */
export const sameView = (shown: Ready, fresh: Ready) => judged(shown) === judged(fresh);

const pass = (title: string, detail: string): Check => ({ state: "pass", title, detail });
const warn = (title: string, detail: string): Check => ({ state: "warn", title, detail });
const fail = (title: string, detail: string): Check => ({ state: "fail", title, detail });

/**
 * Judges a proposal from the chain and its call data. Node trouble is thrown, never guessed around,
 * so a page that could not check something cannot offer to sign.
 */
export async function evaluate(proposal: Proposal): Promise<Evaluation> {
  const { tx } = proposal;
  const pin = PINS[tx.chain];
  if (!pin) return { kind: "no-safe" };
  if (!isAddressEqual(pin.address, tx.safe)) return { kind: "other-safe" };

  const safe = await inspectSafe(tx.chain, pin.address, pin);
  if (!safe.ok) return { kind: "safe-problem", safe, used: tx.nonce < safe.nonce };
  const hashes = hashTx(tx);
  const { valid, dropped } = await verifySignatures(
    hashes.safeTx,
    safe.owners,
    proposal.signatures,
  );
  const base = { kind: "ready" as const, proposal, safe, hashes, signatures: valid, dropped };
  const explained = explain(tx, safe);
  const used = tx.nonce < safe.nonce;
  const isNext = tx.nonce === safe.nonce;
  const checks: Check[] = [
    pass("The Safe is genuine", "Code, owners and settings are as published."),
  ];

  if (!explained.ok) {
    checks.push(...explained.blocked.reasons.map((r) => fail(r.title, r.detail)));
    return {
      ...base,
      description: null,
      blocked: explained.blocked,
      now: null,
      checks,
      used,
      isNext,
      canSign: false,
      canExecute: false,
    };
  }
  const { description } = explained;
  checks.push(
    pass("Known contract and function", "Both are on the DEX223 list built into this app."),
    pass(
      "Plain call, no delegatecall",
      "The Safe calls the contract. It never runs foreign code as itself.",
    ),
    pass("No gas refund", "Nobody is paid from the Safe for sending this."),
  );

  const [onChain, extra, now, simulation] = await Promise.all([
    hashOnChain(tx),
    used ? Promise.resolve([]) : (description.check?.() ?? Promise.resolve([])),
    // A value that cannot be read is shown as unknown. Node trouble still stops everything.
    description.change
      ? description.change.read().catch((e: unknown) => {
          if (e instanceof NodesError) throw e;
          return null;
        })
      : Promise.resolve(null),
    used
      ? Promise.resolve(null)
      : tx.value > safe.balance
        ? Promise.resolve({
            ok: false,
            reason: `The Safe holds ${formatEther(safe.balance)} ETH and this sends ${formatEther(tx.value)} ETH.`,
          })
        : call(tx.chain, { from: safe.address, to: tx.to, value: tx.value, data: tx.data }).then(
            () => ({ ok: true, reason: "" }),
            (e: unknown) => {
              if (e instanceof RevertError)
                return { ok: false, reason: `The contract answered: ${e.reason}.` };
              throw e;
            },
          ),
  ]);

  checks.push(
    onChain.toLowerCase() === hashes.safeTx.toLowerCase()
      ? pass("Hash matches the Safe contract", "Calculated here and confirmed by the contract.")
      : fail("Hash does not match", "The Safe contract calculates a different hash."),
  );
  if (simulation?.ok)
    checks.push(pass("Test run succeeds", "Run from the Safe without sending it."));
  if (simulation && !simulation.ok && isNext) {
    checks.push(fail("This transaction would fail", simulation.reason));
  }
  if (simulation && !simulation.ok && !isNext) {
    checks.push(
      warn(
        "Test run fails today",
        `${simulation.reason} That is normal only if an earlier proposal has to run first.`,
      ),
    );
  }
  checks.push(...extra);
  if (proposal.signatures.length > 0) {
    checks.push(
      dropped > 0
        ? warn(
            `${dropped} ${dropped === 1 ? "signature was" : "signatures were"} thrown out`,
            "They do not match this proposal or any owner. The valid ones still count.",
          )
        : pass(
            `${valid.length} ${valid.length === 1 ? "signature" : "signatures"} verified`,
            "Each one was recovered to an owner and counted once.",
          ),
    );
  }
  if (used) {
    checks.push(
      warn(
        `Number ${tx.nonce} was already used`,
        "This proposal or another one with the same number was executed. It cannot run again.",
      ),
    );
  } else if (isNext) {
    checks.push(
      pass(
        `Number ${tx.nonce} is next`,
        `It can run as soon as it has ${safe.threshold} signatures.`,
      ),
    );
  } else {
    checks.push(
      warn(
        `Waits for number ${safe.nonce}`,
        "Proposals run in order. Earlier numbers have to be executed first.",
      ),
    );
  }

  const clean = checks.every((c) => c.state !== "fail");
  return {
    ...base,
    description,
    blocked: null,
    now,
    checks,
    used,
    isNext,
    canSign: clean && !used,
    canExecute: clean && isNext && valid.length >= safe.threshold,
  };
}
