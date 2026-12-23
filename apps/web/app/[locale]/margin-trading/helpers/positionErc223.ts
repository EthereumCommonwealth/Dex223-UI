import type { LendingOrder, MarginPosition } from "@/app/[locale]/margin-trading/types";
import type { Currency } from "@/sdk_bi/entities/currency";

/**
 * Whether withdrawing `position` sends any ERC-223 token: the contract transfers each asset at the
 * exact address the position holds, and an ERC-223 address is delivered as ERC-223, which a smart
 * account (EIP-7702) can't receive.
 */
export function positionWithdrawDeliversErc223(
  position: Pick<MarginPosition, "assets" | "assetAddresses">,
): boolean {
  const erc20 = new Set(position.assets.map((asset) => asset.wrapped.address0.toLowerCase()));
  const erc223 = new Set(position.assets.map((asset) => asset.wrapped.address1.toLowerCase()));
  return position.assetAddresses.some(({ address, balance }) => {
    const a = address.toLowerCase();
    return balance > 0n && erc223.has(a) && !erc20.has(a);
  });
}

const isErc223Address = (address: string | undefined, token: Currency) => {
  const a = address?.toLowerCase();
  return a === token.wrapped.address1.toLowerCase() && a !== token.wrapped.address0.toLowerCase();
};

/**
 * How `positionClose` can be sent.
 *
 * With `autoWithdraw` the contract also transfers the remaining assets to the position's owner, and
 * the whole close reverts, without a reason, when that wallet can't receive one of them. Without it
 * the position closes and the assets wait in the contract for `positionWithdraw`.
 *
 * Holdings other than the base asset can be sold into it to cover the debt, so with an ERC-223 base
 * asset the owner can be sent ERC-223 even when the position holds none of it now.
 *
 * The liquidation fee always goes to whoever closes, so an ERC-223 fee that wallet can't receive
 * leaves no way to close from it.
 */
export function getPositionClosePayout(
  position: Pick<MarginPosition, "assets" | "assetAddresses"> & {
    order: Pick<
      LendingOrder,
      "liquidationRewardAsset" | "liquidationRewardAddress" | "baseAsset" | "baseAssetAddress"
    >;
  },
  { ownerCanReceive, closerCanReceive }: { ownerCanReceive: boolean; closerCanReceive: boolean },
): { autoWithdraw: boolean; feeBlocked: boolean } {
  const { order } = position;
  const saleCanPayErc223 =
    isErc223Address(order.baseAssetAddress, order.baseAsset) &&
    position.assetAddresses.some(({ balance }) => balance > 0n);

  return {
    autoWithdraw:
      ownerCanReceive || !(saleCanPayErc223 || positionWithdrawDeliversErc223(position)),
    feeBlocked:
      isErc223Address(order.liquidationRewardAddress, order.liquidationRewardAsset) &&
      !closerCanReceive,
  };
}

/** Amounts per on-chain address, as the currencies the dialog shows; both forms of a token add up. */
export function toAssetAmounts(
  amounts: { address: string; amount: bigint }[],
  currencies: Currency[],
): { asset: Currency; balance: bigint }[] {
  const totals = new Map<string, { asset: Currency; balance: bigint }>();
  for (const { address, amount } of amounts) {
    if (amount === 0n) continue;
    const a = address.toLowerCase();
    const matches = currencies.filter((c) =>
      /^0x0+$/.test(a)
        ? c.isNative
        : [c.wrapped.address0, c.wrapped.address1].some((form) => form.toLowerCase() === a),
    );
    const asset = matches.find((c) => !c.isNative) ?? matches[0];
    if (!asset) continue;
    const key = `${asset.isNative}-${asset.wrapped.address0.toLowerCase()}`;
    totals.set(key, { asset, balance: (totals.get(key)?.balance ?? 0n) + amount });
  }
  return [...totals.values()];
}
