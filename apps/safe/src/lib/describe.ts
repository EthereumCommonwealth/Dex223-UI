import {
  type Address,
  decodeFunctionData,
  encodeFunctionData,
  formatEther,
  formatUnits,
  getAddress,
  type Hex,
  isAddressEqual,
  parseAbi,
  toFunctionSelector,
  toFunctionSignature,
  zeroAddress,
} from "viem";

import { ABIS, findContract, type Known, nameOf } from "../config/contracts";
import type { ChainId } from "../config/network";
import { getCode, NodesError, read } from "./rpc";
import { type Check, isWalletCode, SAFE_ABI, type SafeState, type SafeTx } from "./safe";

export type Impact = "low" | "medium" | "high";

export interface Param {
  name: string;
  value: string;
}

export interface Description {
  title: string;
  summary: string;
  impact: Impact;
  contract: string;
  signature: string;
  params: Param[];
  /** High impact: the signer types both ends of each of these addresses. */
  confirm?: { label: string; address: Address }[];
  /** The value on chain that this transaction changes. */
  change?: { read: () => Promise<string>; after: string };
  /** Extra checks for this action. */
  check?: () => Promise<Check[]>;
}

export interface Blocked {
  reasons: { title: string; detail: string }[];
  contract: string;
  signature: string;
}

export type Explained = { ok: true; description: Description } | { ok: false; blocked: Blocked };

export const STATE_ABI = parseAbi([
  "function owner() view returns (address)",
  "function pendingOwner() view returns (address)",
  "function revenue() view returns (address)",
  "function defaultFeeProtocol0() view returns (uint8)",
  "function defaultFeeProtocol1() view returns (uint8)",
  "function feeAmountTickSpacing(uint24) view returns (int24)",
  "function url() view returns (string)",
  // Pools return the ERC-20 and the ERC-223 address. Only the first is needed.
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function fee() view returns (uint24)",
  "function getPool(address,address,uint24) view returns (address)",
  "struct Price { address token; uint256 price; }",
  "function getPrices() view returns (Price[])",
  "function minLiquidity(address,address) view returns (uint128)",
  "function balanceOf(address) view returns (uint256)",
]);

const SAFE_ADMIN_ABI = SAFE_ABI.filter(
  (f) => f.name === "swapOwner" || f.name === "changeThreshold",
);

class Refused extends Error {
  constructor(
    public readonly title: string,
    public readonly detail: string,
  ) {
    super(title);
  }
}

export const feeText = (fee: number) => (fee === 0 ? "Off" : `1/${fee} of swap fees`);

const checkFee = (fee: number) => {
  if (fee !== 0 && (fee < 4 || fee > 10)) {
    throw new Refused("Invalid protocol fee", "The fee has to be off, or from 1/4 to 1/10.");
  }
};

const isSafeUrl = (url: string) => /^https:\/\/[\x21-\x7e]{1,200}$/.test(url);

/** Name and full address. An address without a name is always shown as such. */
export const label = (chain: ChainId, address: Address) => {
  const full = getAddress(address);
  if (isAddressEqual(full, zeroAddress)) return "None";
  const name = nameOf(chain, full);
  return name ? `${name}\n${full}` : full;
};

const amountText = (chain: ChainId, token: Address, amount: bigint) => {
  if (isAddressEqual(token, zeroAddress)) return `${formatEther(amount)} ETH`;
  const known = findContract(chain, token);
  return known?.kind === "token" && known.decimals !== undefined
    ? `${formatUnits(amount, known.decimals)} ${known.symbol}`
    : `${amount} (smallest units; this token is not on the app's list)`;
};

const priceText = (chain: ChainId, token: Address, price = 0n) =>
  price === 0n ? "Not accepted" : amountText(chain, token, price);

const needsCode =
  (chain: ChainId, address: Address, what: string) => async (): Promise<Check[]> => {
    const isWallet = isWalletCode(await getCode(chain, address));
    return isWallet
      ? [
          {
            state: "fail",
            title: `${what} is not a contract`,
            detail: "There is no contract code at this address.",
          },
        ]
      : [];
  };

const ownerCheck = (chain: ChainId, address: Address) => async (): Promise<Check[]> => {
  const isWallet = isWalletCode(await getCode(chain, address));
  return isWallet
    ? [
        {
          state: "warn",
          title: "The new owner is a single wallet",
          detail: "One key would hold control instead of this Safe's owners.",
        },
      ]
    : [];
};

async function poolInFactory(chain: ChainId, factory: Address | undefined, pool: Address) {
  if (!factory) return false;
  try {
    const [token0, token1, fee] = await Promise.all([
      read(chain, pool, STATE_ABI, "token0"),
      read(chain, pool, STATE_ABI, "token1"),
      read(chain, pool, STATE_ABI, "fee"),
    ]);
    const known = await read(chain, factory, STATE_ABI, "getPool", [token0, token1, fee]);
    return isAddressEqual(known, pool);
  } catch (e) {
    // Node trouble is not an answer. Anything else means that it does not behave like a pool.
    if (e instanceof NodesError) throw e;
    return false;
  }
}

/** Without any price left, a listing contract lists every token for free. */
async function priceChecks(
  chain: ChainId,
  listing: Address,
  token: Address,
  price: bigint,
  isNext: boolean,
): Promise<Check[]> {
  // Two removals signed together could each look fine and still leave no price once both have run.
  if (price === 0n && !isNext) {
    return [
      {
        state: "fail",
        title: "Sign this only when it is next",
        detail: "Removing a price is safe only if it is checked right before it runs.",
      },
    ];
  }
  const prices = await read(chain, listing, STATE_ABI, "getPrices");
  const others = prices.filter((p) => !isAddressEqual(p.token, token));
  if (price === 0n && prices.length > 0 && others.length === 0) {
    return [
      {
        state: "fail",
        title: "Listing would become free for everyone",
        detail: "This is the only price left. Set a price in another asset first.",
      },
    ];
  }
  if (price > 0n && prices.length === 0) {
    return [
      {
        state: "warn",
        title: "Listing here is free today",
        detail: "It has no price yet. This one would make it paid.",
      },
    ];
  }
  return [];
}

interface Context {
  /** Whether the proposal is the next one the Safe can run. */
  isNext: boolean;
  chain: ChainId;
  safe: SafeState;
}

type Core = Omit<Description, "contract" | "signature">;

const transferOwnership = (
  { chain, safe }: Context,
  contract: Known,
  next: Address,
  { twoStep, holder = safe.address }: { twoStep: boolean; holder?: Address },
): Core => {
  const toSafe = isAddressEqual(next, safe.address);
  const viaCollector = !isAddressEqual(holder, safe.address);
  if (isAddressEqual(next, zeroAddress) || isAddressEqual(next, contract.address)) {
    throw new Refused("Unusable new owner", "Nobody could control the contract afterwards.");
  }
  if (!twoStep && isAddressEqual(next, holder)) {
    throw new Refused("No change", "The new owner already owns this contract.");
  }
  const collectorLoses = viaCollector
    ? " The fee collector can then no longer collect or change protocol fees on its pools."
    : "";
  return {
    title: twoStep
      ? toSafe
        ? `Withdraw the ownership offer for ${contract.name}`
        : `Offer ownership of ${contract.name} to a new address`
      : toSafe
        ? `Move ${contract.name} from the fee collector to this Safe`
        : `Transfer ${contract.name} to a new owner`,
    summary: twoStep
      ? toSafe
        ? "Replaces an open offer with this Safe, so the address offered before can no longer accept. This Safe stays the owner."
        : "The new address gets control once it accepts. Until then this Safe stays the owner."
      : toSafe
        ? `This Safe then controls the factory directly.${collectorLoses}`
        : `The new address gets full control right away. The Safe cannot take it back.${collectorLoses}`,
    impact: "high",
    params: [{ name: "New owner", value: label(chain, next) }],
    confirm: [{ label: "New owner", address: next }],
    change: {
      read: async () =>
        label(
          chain,
          await read(chain, contract.address, STATE_ABI, twoStep ? "pendingOwner" : "owner"),
        ),
      after: label(chain, next),
    },
    check: ownerCheck(chain, next),
  };
};

const acceptOwnership = ({ chain, safe }: Context, contract: Known): Core => ({
  title: `Accept ownership of ${contract.name}`,
  summary: "Finishes a handover that the current owner already started.",
  impact: "low",
  params: [],
  change: {
    read: async () => label(chain, await read(chain, contract.address, STATE_ABI, "owner")),
    after: label(chain, safe.address),
  },
});

function decodeStrict<const abi extends readonly unknown[]>(abi: abi, data: Hex) {
  try {
    const decoded = decodeFunctionData({ abi, data });
    // Extra or oddly packed bytes would not show in the decoded values, so they are refused.
    const again = encodeFunctionData({ abi, ...decoded } as Parameters<
      typeof encodeFunctionData
    >[0]);
    return again.toLowerCase() === data.toLowerCase() ? decoded : null;
  } catch {
    return null;
  }
}

const unknownFunction = () =>
  new Refused(
    "Unknown function",
    "This app cannot say what this call does, so it cannot be signed here.",
  );

const signatureOf = (abi: readonly unknown[], data: Hex) => {
  const item = (abi as (typeof SAFE_ABI)[number][]).find(
    (f) => f.type === "function" && toFunctionSelector(f) === data.slice(0, 10).toLowerCase(),
  );
  return item ? toFunctionSignature(item) : `Unknown (${data.slice(0, 10)})`;
};

/** `holder` is the contract the call comes from: the Safe, or the collector that owns the factory. */
function describeFactory(
  context: Context,
  contract: Known,
  data: Hex,
  holder: Address = context.safe.address,
): Core {
  const { chain } = context;
  const call = decodeStrict(ABIS.factory, data);
  if (!call) throw unknownFunction();
  if (call.functionName === "setOwner") {
    return transferOwnership(context, contract, call.args[0], { twoStep: false, holder });
  }
  const [fee, spacing] = call.args;
  return {
    title: `Enable the ${fee / 10_000}% fee tier on ${contract.name}`,
    summary: "Anyone can then create pools with this fee. A fee tier cannot be removed later.",
    impact: "medium",
    params: [
      { name: "Pool fee", value: `${fee / 10_000}%` },
      { name: "Tick spacing", value: String(spacing) },
    ],
    change: {
      read: async () => {
        const now = await read(chain, contract.address, STATE_ABI, "feeAmountTickSpacing", [fee]);
        return now === 0 ? "Not enabled" : `Enabled, tick spacing ${now}`;
      },
      after: `Enabled, tick spacing ${spacing}`,
    },
  };
}

function describeCollector(context: Context, contract: Known, data: Hex): Core {
  const { chain, safe } = context;
  const call = decodeStrict(ABIS.collector, data);
  if (!call) throw unknownFunction();
  switch (call.functionName) {
    case "acceptOwnership":
      return acceptOwnership(context, contract);
    case "transferOwnership":
      return transferOwnership(context, contract, call.args[0], { twoStep: true });
    case "setRevenue": {
      const [revenue] = call.args;
      if (isAddressEqual(revenue, safe.address)) {
        throw new Refused("Unusable destination", "The Safe cannot pay fees out to stakers.");
      }
      return {
        title: "Change where protocol fees go",
        summary: "Every later fee collection, from every pool, is paid to this address.",
        impact: "high",
        params: [{ name: "New destination", value: label(chain, revenue) }],
        confirm: [{ label: "New destination", address: revenue }],
        change: {
          read: async () => label(chain, await read(chain, contract.address, STATE_ABI, "revenue")),
          after: label(chain, revenue),
        },
        check: needsCode(chain, revenue, "The new destination"),
      };
    }
    case "setDefaultFeeProtocol": {
      const [fee0, fee1] = call.args;
      checkFee(fee0);
      checkFee(fee1);
      const text = (a: number, b: number) =>
        a === b ? feeText(a) : `Token 0: ${feeText(a)}\nToken 1: ${feeText(b)}`;
      return {
        title:
          fee0 === fee1
            ? fee0 === 0
              ? "Turn the default protocol fee off"
              : `Set the default protocol fee to 1/${fee0} of swap fees`
            : "Set the default protocol fee",
        summary:
          "Used when fees are switched on for a pool. A pool that is already on keeps its fee until someone refreshes it.",
        impact: "medium",
        params: [
          { name: "Fee on token 0", value: feeText(fee0) },
          { name: "Fee on token 1", value: feeText(fee1) },
        ],
        change: {
          read: async () => {
            const [now0, now1] = await Promise.all([
              read(chain, contract.address, STATE_ABI, "defaultFeeProtocol0"),
              read(chain, contract.address, STATE_ABI, "defaultFeeProtocol1"),
            ]);
            return text(now0, now1);
          },
          after: text(fee0, fee1),
        },
      };
    }
    case "setPoolFeeProtocol": {
      const [pool, fee0, fee1, custom] = call.args;
      checkFee(fee0);
      checkFee(fee1);
      return {
        title: "Set the protocol fee of one pool",
        summary: custom
          ? "Takes effect right away. The pool then keeps this fee when the default changes."
          : "Takes effect right away. The pool goes back to the default the next time fees are refreshed.",
        impact: "medium",
        params: [
          { name: "Pool", value: label(chain, pool) },
          { name: "Fee on token 0", value: feeText(fee0) },
          { name: "Fee on token 1", value: feeText(fee1) },
          { name: "Keep when the default changes", value: custom ? "Yes" : "No" },
        ],
        check: async () => {
          // A fake pool can name any factory as its own, so the factory is asked instead.
          const registered = await poolInFactory(chain, contract.factory, pool);
          return registered
            ? []
            : [
                {
                  state: "fail",
                  title: "Not a DEX223 pool",
                  detail: "The collector's factory does not know this address as one of its pools.",
                },
              ];
        },
      };
    }
    case "execute": {
      const [target, value, inner] = call.args;
      const factory = findContract(chain, target);
      if (
        !factory ||
        factory.kind !== "factory" ||
        !contract.factory ||
        !isAddressEqual(target, contract.factory)
      ) {
        throw new Refused(
          "Unknown contract inside the call",
          `The collector would call ${getAddress(target)}, which this app does not allow.`,
        );
      }
      if (value !== 0n) {
        throw new Refused("Unexpected ETH", "The inner call would send ETH with it.");
      }
      const core = describeFactory(context, factory, inner, contract.address);
      return {
        ...core,
        params: [
          { name: "Called through", value: "Fee collector, which owns this factory" },
          { name: "Inner contract", value: label(chain, target) },
          { name: "Inner function", value: signatureOf(ABIS.factory, inner) },
          ...core.params,
        ],
      };
    }
  }
}

function describeListing(context: Context, contract: Known, data: Hex): Core {
  const { chain } = context;
  const call = decodeStrict(ABIS.listing, data);
  if (!call) throw unknownFunction();
  switch (call.functionName) {
    case "transferOwnership":
      return transferOwnership(context, contract, call.args[0], { twoStep: false });
    case "updateMe": {
      const [url] = call.args;
      if (!isSafeUrl(url)) {
        throw new Refused(
          "Unusable link",
          "The web address must start with https:// and be plain text.",
        );
      }
      return {
        title: `Change the web address of ${contract.name}`,
        summary: "Shown to people who look at this listing contract.",
        impact: "low",
        params: [{ name: "Web address", value: url }],
        change: {
          read: async () => {
            const now = await read(chain, contract.address, STATE_ABI, "url");
            return isSafeUrl(now) ? now : "Unreadable text";
          },
          after: url,
        },
      };
    }
    case "setPaymentPrice": {
      const [token, price] = call.args;
      return {
        title:
          price === 0n
            ? `Stop accepting a token on ${contract.name}`
            : `Set a listing price on ${contract.name}`,
        summary:
          price === 0n
            ? "Listings can no longer be paid for with this token."
            : "What someone pays, in this token, to list a token.",
        impact: "medium",
        params: [
          {
            name: "Paid with",
            value: isAddressEqual(token, zeroAddress) ? "ETH" : label(chain, token),
          },
          { name: "Price", value: price === 0n ? "Removed" : amountText(chain, token, price) },
        ],
        change: {
          read: async () => {
            const prices = await read(chain, contract.address, STATE_ABI, "getPrices");
            return priceText(
              chain,
              token,
              prices.find((p) => isAddressEqual(p.token, token))?.price,
            );
          },
          after: priceText(chain, token, price),
        },
        check: () => priceChecks(chain, contract.address, token, price, context.isNext),
      };
    }
    case "extractTokens": {
      const [token, amount] = call.args;
      return {
        title: `Withdraw listing payments from ${contract.name}`,
        summary: "Moves payments the listing contract collected into this Safe.",
        impact: "low",
        params: [
          {
            name: "Asset",
            value: isAddressEqual(token, zeroAddress) ? "ETH" : label(chain, token),
          },
          { name: "Amount", value: amountText(chain, token, amount) },
          { name: "Goes to", value: label(chain, context.safe.address) },
        ],
      };
    }
  }
}

function describeOracle(context: Context, contract: Known, data: Hex): Core {
  const { chain } = context;
  const call = decodeStrict(ABIS.oracle, data);
  if (!call) throw unknownFunction();
  switch (call.functionName) {
    case "acceptOwnership":
      return acceptOwnership(context, contract);
    case "transferOwnership":
      return transferOwnership(context, contract, call.args[0], { twoStep: true });
    case "setMinLiquidity": {
      const [a, b, minimum] = call.args;
      return {
        title: "Set the minimum liquidity for a price",
        summary:
          "The margin oracle ignores moments when the pair had less than this. Too low lets thin liquidity set prices. Too high leaves no price.",
        impact: "high",
        params: [
          { name: "Token A", value: label(chain, a) },
          { name: "Token B", value: label(chain, b) },
          { name: "Minimum liquidity", value: String(minimum) },
        ],
        confirm: [
          { label: "Token A", address: a },
          { label: "Token B", address: b },
        ],
      };
    }
  }
}

function describeToken({ chain, safe }: Context, contract: Known, data: Hex): Core {
  const call = decodeStrict(ABIS.token, data);
  if (!call) throw unknownFunction();
  const [to, amount] = call.args;
  return describeSend(chain, safe, to, amountText(chain, contract.address, amount));
}

function describeSend(chain: ChainId, safe: SafeState, to: Address, amount: string): Core {
  if (isAddressEqual(to, zeroAddress) || isAddressEqual(to, safe.address)) {
    throw new Refused("Unusable recipient", "The money would be lost or not move at all.");
  }
  const known = nameOf(chain, to);
  return {
    title: `Send ${amount} from the Safe`,
    summary: "The money leaves the Safe and cannot be called back.",
    impact: "high",
    params: [
      { name: "Recipient", value: label(chain, to) },
      { name: "Amount", value: amount },
    ],
    confirm: [{ label: "Recipient", address: to }],
    ...(known && {
      check: async () => [
        {
          state: "warn" as const,
          title: `The recipient is known here as "${known}"`,
          detail: "Money sent to a contract by mistake is usually lost.",
        },
      ],
    }),
  };
}

function describeSafe({ chain, safe }: Context, tx: SafeTx): Core {
  if (tx.data === "0x") {
    return {
      title: `Use up number ${tx.nonce} without doing anything`,
      summary: `An empty transaction. Once it is executed, no other proposal with number ${tx.nonce} can ever run. Use it to cancel a proposal or to test signing.`,
      impact: "low",
      params: [],
    };
  }
  const call = decodeStrict(SAFE_ADMIN_ABI, tx.data);
  if (!call) {
    throw new Refused(
      "Unsupported change to the Safe",
      "Modules, guards and other settings can hand over control of the Safe. This app does not sign them.",
    );
  }
  if (call.functionName === "changeThreshold") {
    const next = Number(call.args[0]);
    if (call.args[0] < 2n || call.args[0] > BigInt(safe.owners.length)) {
      throw new Refused(
        "Unsafe number of signatures",
        `It has to be between 2 and ${safe.owners.length}.`,
      );
    }
    return {
      title: `Require ${next} signatures instead of ${safe.threshold}`,
      summary:
        "Applies to every later transaction. Signing in this app stays off afterwards until the published owner list is updated.",
      impact: "high",
      params: [{ name: "Signatures needed", value: String(next) }],
      confirm: [{ label: "This Safe's address", address: safe.address }],
      change: {
        read: async () => String(await read(chain, safe.address, SAFE_ABI, "getThreshold")),
        after: String(next),
      },
    };
  }
  const [, oldOwner, newOwner] = call.args;
  if (
    !safe.owners.some((o) => isAddressEqual(o, oldOwner)) ||
    safe.owners.some((o) => isAddressEqual(o, newOwner)) ||
    isAddressEqual(newOwner, safe.address) ||
    BigInt(newOwner) <= 1n
  ) {
    throw new Refused(
      "Unusable owner change",
      "The old owner has to be a current owner, and the new one has to be a new wallet.",
    );
  }
  return {
    title: "Replace an owner of this Safe",
    summary:
      "The old wallet can no longer sign and the new one can. Signing in this app stays off afterwards until the published owner list is updated.",
    impact: "high",
    params: [
      { name: "Remove", value: label(chain, oldOwner) },
      { name: "Add", value: label(chain, newOwner) },
    ],
    confirm: [{ label: "New owner", address: newOwner }],
    check: async () =>
      isWalletCode(await getCode(chain, newOwner))
        ? []
        : [
            {
              state: "fail",
              title: "The new owner is a contract",
              detail: "This app supports owners that are wallets with their own key.",
            },
          ],
  };
}

const EDGE = 8;

/**
 * True for the first 8 and last 8 characters after 0x, or the whole address. An address with one
 * matching end is found in minutes on a normal computer. Sixteen characters are out of reach.
 */
export function confirmsAddress(typed: string, address: Address): boolean {
  const text = typed
    .toLowerCase()
    .replace(/^\s*0x/, "")
    .replace(/[^0-9a-z]/g, "");
  const full = address.slice(2).toLowerCase();
  return text === full || text === full.slice(0, EDGE) + full.slice(-EDGE);
}

/** Works out what a transaction does from its call data alone. */
export function explain(tx: SafeTx, safe: SafeState): Explained {
  const { chain, to, data, value } = tx;
  const known = findContract(chain, to);
  const isSafe = isAddressEqual(to, safe.address);
  const isSend = data === "0x" && value > 0n && !isSafe;
  const abi = isSafe ? SAFE_ADMIN_ABI : known ? ABIS[known.kind] : [];
  const contract = isSafe ? "This Safe" : (known?.name ?? (isSend ? "Recipient" : "Unknown"));
  const signature = data === "0x" ? "None" : signatureOf(abi, data);
  const reasons: Blocked["reasons"] = [];
  const context: Context = { chain, safe, isNext: tx.nonce === safe.nonce };

  if (tx.operation !== 0) {
    reasons.push({
      title: "It uses delegatecall",
      detail:
        "That runs another contract as if it were the Safe. It could replace the owners or empty the Safe. This app never signs one.",
    });
  }
  let core: Core | null = null;
  try {
    if (isSend) {
      core = describeSend(chain, safe, to, `${formatEther(value)} ETH`);
    } else if (value !== 0n) {
      throw new Refused("Unexpected ETH", "This call would send ETH that it does not need.");
    } else if (isSafe) {
      core = describeSafe(context, tx);
    } else if (!known) {
      throw new Refused(
        "Unknown contract",
        `${getAddress(to)} is not on the DEX223 list. This app cannot say what it does.`,
      );
    } else {
      const describers = {
        factory: (c: Context, k: Known, d: Hex) => describeFactory(c, k, d),
        collector: describeCollector,
        listing: describeListing,
        oracle: describeOracle,
        token: describeToken,
      };
      core = describers[known.kind](context, known, data);
    }
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    reasons.push({ title: error.title, detail: error.detail });
  }
  return core && reasons.length === 0
    ? { ok: true, description: { ...core, contract, signature } }
    : { ok: false, blocked: { reasons, contract, signature } };
}
