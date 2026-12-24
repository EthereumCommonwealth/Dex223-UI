import {
  type Address,
  encodeFunctionData,
  getAddress,
  type Hex,
  isAddress,
  isAddressEqual,
  parseUnits,
  zeroAddress,
} from "viem";

import { ABIS, CONTRACTS, findContract, type Known } from "../config/contracts";
import type { ChainId } from "../config/network";
import { type Impact, STATE_ABI } from "./describe";
import { read } from "./rpc";
import { SAFE_ABI, type SafeState } from "./safe";

export type FieldType =
  | "address"
  | "fee"
  | "number"
  | "amount"
  | "url"
  | "yesno"
  | "owner"
  | "asset";

export interface Field {
  key: string;
  label: string;
  type: FieldType;
  hint?: string;
}

export type Values = Record<string, string>;

export class FieldError extends Error {
  constructor(
    public readonly key: string,
    message: string,
  ) {
    super(message);
  }
}

export interface Action {
  id: string;
  group: string;
  title: string;
  detail: string;
  impact: Impact;
  fields: Field[];
  build(values: Values, safe: SafeState): { to: Address; value: bigint; data: Hex };
}

export function toAddress(values: Values, key: string): Address {
  const text = (values[key] ?? "").trim();
  if (!isAddress(text)) {
    throw new FieldError(
      key,
      "Enter a full Ethereum address. Check that every character is right.",
    );
  }
  if (isAddressEqual(text, zeroAddress)) throw new FieldError(key, "This is the empty address.");
  return getAddress(text);
}

const toFee = (values: Values, key: string) => {
  const fee = Number(values[key] ?? "0");
  if (fee !== 0 && !(Number.isInteger(fee) && fee >= 4 && fee <= 10)) {
    throw new FieldError(key, "Pick a fee from the list.");
  }
  return fee;
};

const toInteger = (values: Values, key: string, max: bigint) => {
  const text = (values[key] ?? "").trim();
  if (!/^\d{1,40}$/.test(text)) throw new FieldError(key, "Enter a whole number.");
  if (BigInt(text) > max) throw new FieldError(key, `Enter ${max} or less.`);
  return BigInt(text);
};

const toAmount = (values: Values, key: string, decimals: number, allowZero = false) => {
  const text = (values[key] ?? "").trim();
  const [, fraction = ""] = text.split(".");
  if (!/^\d{1,30}(?:\.\d+)?$/.test(text) || fraction.length > decimals) {
    throw new FieldError(key, `Enter a number with at most ${decimals} decimals.`);
  }
  const amount = parseUnits(text, decimals);
  if (amount === 0n && !allowZero) throw new FieldError(key, "Enter more than zero.");
  return amount;
};

/** An asset field holds "ETH" or a token address from the app's list. */
const toAsset = (chain: ChainId, values: Values, key: string) => {
  const text = values[key] || "ETH";
  if (text === "ETH") return { address: zeroAddress as Address, decimals: 18 };
  const known = isAddress(text) ? findContract(chain, text) : undefined;
  if (!known || known.kind !== "token") throw new FieldError(key, "Pick an asset from the list.");
  return { address: known.address, decimals: known.decimals ?? 18 };
};

const newOwnerField: Field = { key: "owner", label: "New owner", type: "address" };

function collectorActions(contract: Known): Action[] {
  const { address: to, name: group } = contract;
  const abi = ABIS.collector;
  return [
    {
      id: `${to}:default-fee`,
      group,
      title: "Set the default protocol fee",
      detail: "For pools switched on or refreshed from now on",
      impact: "medium",
      fields: [
        { key: "fee0", label: "Fee on token 0", type: "fee" },
        { key: "fee1", label: "Fee on token 1", type: "fee" },
      ],
      build: (v) => ({
        to,
        value: 0n,
        data: encodeFunctionData({
          abi,
          functionName: "setDefaultFeeProtocol",
          args: [toFee(v, "fee0"), toFee(v, "fee1")],
        }),
      }),
    },
    {
      id: `${to}:pool-fee`,
      group,
      title: "Set one pool's protocol fee",
      detail: "Takes effect right away",
      impact: "medium",
      fields: [
        { key: "pool", label: "Pool", type: "address" },
        { key: "fee0", label: "Fee on token 0", type: "fee" },
        { key: "fee1", label: "Fee on token 1", type: "fee" },
        { key: "custom", label: "Keep when the default changes", type: "yesno" },
      ],
      build: (v) => ({
        to,
        value: 0n,
        data: encodeFunctionData({
          abi,
          functionName: "setPoolFeeProtocol",
          args: [toAddress(v, "pool"), toFee(v, "fee0"), toFee(v, "fee1"), v.custom !== "no"],
        }),
      }),
    },
    {
      id: `${to}:revenue`,
      group,
      title: "Change where fees go",
      detail: "Every future collection",
      impact: "high",
      fields: [{ key: "revenue", label: "New destination contract", type: "address" }],
      build: (v) => ({
        to,
        value: 0n,
        data: encodeFunctionData({
          abi,
          functionName: "setRevenue",
          args: [toAddress(v, "revenue")],
        }),
      }),
    },
    ...twoStepActions(contract),
  ];
}

function twoStepActions({ address: to, name: group }: Known): Action[] {
  // The collector and the oracle share these two functions.
  const abi = ABIS.oracle;
  return [
    {
      id: `${to}:accept`,
      group,
      title: "Accept ownership",
      detail: "Finishes a handover to this Safe",
      impact: "low",
      fields: [],
      build: () => ({
        to,
        value: 0n,
        data: encodeFunctionData({ abi, functionName: "acceptOwnership" }),
      }),
    },
    {
      id: `${to}:transfer`,
      group,
      title: "Offer ownership",
      detail: "The new owner has to accept",
      impact: "high",
      fields: [newOwnerField],
      build: (v) => ({
        to,
        value: 0n,
        data: encodeFunctionData({
          abi,
          functionName: "transferOwnership",
          args: [toAddress(v, "owner")],
        }),
      }),
    },
  ];
}

const minLiquidityAction = ({ address: to, name: group }: Known): Action => ({
  id: `${to}:min-liquidity`,
  group,
  title: "Set the minimum liquidity for a price",
  detail: "Guards margin prices against thin pools",
  impact: "high",
  fields: [
    { key: "a", label: "Token A", type: "address" },
    { key: "b", label: "Token B", type: "address" },
    {
      key: "minimum",
      label: "Minimum liquidity",
      type: "number",
      hint: "In the pool's own liquidity units.",
    },
  ],
  build: (v) => ({
    to,
    value: 0n,
    data: encodeFunctionData({
      abi: ABIS.oracle,
      functionName: "setMinLiquidity",
      args: [toAddress(v, "a"), toAddress(v, "b"), toInteger(v, "minimum", (1n << 128n) - 1n)],
    }),
  }),
});

/** A factory owned by the collector is reached through the collector's execute function. */
function factoryActions(contract: Known, collector: Known | undefined): Action[] {
  const wrap = (data: Hex) =>
    collector
      ? {
          to: collector.address,
          value: 0n,
          data: encodeFunctionData({
            abi: ABIS.collector,
            functionName: "execute",
            args: [contract.address, 0n, data],
          }),
        }
      : { to: contract.address, value: 0n, data };
  const abi = ABIS.factory;
  return [
    {
      id: `${contract.address}:tier`,
      group: contract.name,
      title: "Enable a fee tier",
      detail: "Cannot be removed later",
      impact: "medium",
      fields: [
        {
          key: "fee",
          label: "Pool fee",
          type: "number",
          hint: "In hundredths of a basis point: 100 is 0.01%, 3000 is 0.3%.",
        },
        { key: "spacing", label: "Tick spacing", type: "number", hint: "From 1 to 16383." },
      ],
      build: (v) => {
        const fee = toInteger(v, "fee", 999_999n);
        const spacing = toInteger(v, "spacing", 16_383n);
        if (spacing === 0n) throw new FieldError("spacing", "Enter a number from 1 to 16383.");
        return wrap(
          encodeFunctionData({
            abi,
            functionName: "enableFeeAmount",
            args: [Number(fee), Number(spacing)],
          }),
        );
      },
    },
    {
      id: `${contract.address}:owner`,
      group: contract.name,
      title: "Transfer ownership",
      detail: "One step, no way back",
      impact: "high",
      fields: [newOwnerField],
      build: (v) =>
        wrap(encodeFunctionData({ abi, functionName: "setOwner", args: [toAddress(v, "owner")] })),
    },
  ];
}

function listingActions(chain: ChainId, { address: to, name: group }: Known): Action[] {
  const abi = ABIS.listing;
  return [
    {
      id: `${to}:price`,
      group,
      title: "Set a listing price",
      detail: "Zero stops accepting that asset. The last price cannot be removed",
      impact: "medium",
      fields: [
        { key: "asset", label: "Paid with", type: "asset" },
        { key: "price", label: "Price", type: "amount" },
      ],
      build: (v) => {
        const asset = toAsset(chain, v, "asset");
        return {
          to,
          value: 0n,
          data: encodeFunctionData({
            abi,
            functionName: "setPaymentPrice",
            args: [asset.address, toAmount(v, "price", asset.decimals, true)],
          }),
        };
      },
    },
    {
      id: `${to}:withdraw`,
      group,
      title: "Withdraw listing payments",
      detail: "Into this Safe",
      impact: "low",
      fields: [
        { key: "asset", label: "Asset", type: "asset" },
        { key: "amount", label: "Amount", type: "amount" },
      ],
      build: (v) => {
        const asset = toAsset(chain, v, "asset");
        return {
          to,
          value: 0n,
          data: encodeFunctionData({
            abi,
            functionName: "extractTokens",
            args: [asset.address, toAmount(v, "amount", asset.decimals)],
          }),
        };
      },
    },
    {
      id: `${to}:url`,
      group,
      title: "Change the web address",
      detail: "Shown with the listing contract",
      impact: "low",
      fields: [{ key: "url", label: "Web address", type: "url" }],
      build: (v) => {
        const url = (v.url ?? "").trim();
        if (!/^https:\/\/[\x21-\x7e]{1,200}$/.test(url)) {
          throw new FieldError("url", "Enter an address that starts with https://");
        }
        return {
          to,
          value: 0n,
          data: encodeFunctionData({ abi, functionName: "updateMe", args: [url] }),
        };
      },
    },
    {
      id: `${to}:transfer`,
      group,
      title: "Transfer ownership",
      detail: "One step, no way back",
      impact: "high",
      fields: [newOwnerField],
      build: (v) => ({
        to,
        value: 0n,
        data: encodeFunctionData({
          abi,
          functionName: "transferOwnership",
          args: [toAddress(v, "owner")],
        }),
      }),
    },
  ];
}

const SENTINEL: Address = "0x0000000000000000000000000000000000000001";

function safeActions(chain: ChainId): Action[] {
  return [
    {
      id: "safe:empty",
      group: "Safe",
      title: "Test signing or cancel a number",
      detail: "Does nothing except use up its number",
      impact: "low",
      fields: [],
      build: (_, safe) => ({ to: safe.address, value: 0n, data: "0x" }),
    },
    {
      id: "safe:send",
      group: "Safe",
      title: "Send money",
      detail: "ETH or a listed token",
      impact: "high",
      fields: [
        { key: "asset", label: "Asset", type: "asset" },
        { key: "amount", label: "Amount", type: "amount" },
        { key: "to", label: "Recipient", type: "address" },
      ],
      build: (v) => {
        const asset = toAsset(chain, v, "asset");
        const amount = toAmount(v, "amount", asset.decimals);
        const recipient = toAddress(v, "to");
        return isAddressEqual(asset.address, zeroAddress)
          ? { to: recipient, value: amount, data: "0x" }
          : {
              to: asset.address,
              value: 0n,
              data: encodeFunctionData({
                abi: ABIS.token,
                functionName: "transfer",
                args: [recipient, amount],
              }),
            };
      },
    },
    {
      id: "safe:swap-owner",
      group: "Safe",
      title: "Replace an owner",
      detail: "Lost or changed key",
      impact: "high",
      fields: [
        { key: "old", label: "Owner to remove", type: "owner" },
        { key: "new", label: "New owner", type: "address" },
      ],
      build: (v, safe) => {
        const old = toAddress(v, "old");
        const index = safe.owners.findIndex((o) => isAddressEqual(o, old));
        if (index === -1) throw new FieldError("old", "Pick a current owner.");
        // The Safe keeps owners as a linked list and needs the entry before the one it replaces.
        const previous = index === 0 ? SENTINEL : safe.owners[index - 1]!;
        return {
          to: safe.address,
          value: 0n,
          data: encodeFunctionData({
            abi: SAFE_ABI,
            functionName: "swapOwner",
            args: [previous, old, toAddress(v, "new")],
          }),
        };
      },
    },
    {
      id: "safe:threshold",
      group: "Safe",
      title: "Change signatures needed",
      detail: "At least 2",
      impact: "high",
      fields: [{ key: "threshold", label: "Signatures needed", type: "number" }],
      build: (v, safe) => {
        const next = toInteger(v, "threshold", BigInt(safe.owners.length));
        if (next < 2n) throw new FieldError("threshold", "At least 2 signatures are needed.");
        return {
          to: safe.address,
          value: 0n,
          data: encodeFunctionData({
            abi: SAFE_ABI,
            functionName: "changeThreshold",
            args: [next],
          }),
        };
      },
    },
  ];
}

/** Factories the Safe owns itself. The others are reached through the collector that owns them. */
export async function factoriesHeldBy(chain: ChainId, safe: Address): Promise<Address[]> {
  const factories = CONTRACTS[chain].filter((c) => c.kind === "factory").map((c) => c.address);
  const owners = await Promise.all(factories.map((f) => read(chain, f, STATE_ABI, "owner")));
  return factories.filter((_, i) => isAddressEqual(owners[i]!, safe));
}

export function actionsFor(chain: ChainId, held: readonly Address[] = []): Action[] {
  const contracts = CONTRACTS[chain];
  const collectorOf = (factory: Address) =>
    contracts.find((c) => c.factory && isAddressEqual(c.factory, factory));
  return [
    ...contracts.flatMap((c): Action[] => {
      switch (c.kind) {
        case "collector":
          return collectorActions(c);
        case "factory":
          return factoryActions(
            c,
            held.some((h) => isAddressEqual(h, c.address)) ? undefined : collectorOf(c.address),
          );
        case "listing":
          return listingActions(chain, c);
        case "oracle":
          return [minLiquidityAction(c), ...twoStepActions(c)];
        case "token":
          return [];
      }
    }),
    ...safeActions(chain),
  ];
}
