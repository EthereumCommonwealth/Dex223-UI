import type { LendingOrder, MarginPosition } from "@/app/[locale]/margin-trading/types";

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

/**
 * How `positionClose` can be sent.
 *
 * With `autoWithdraw` the contract also transfers the remaining assets to the position's owner, and
 * the whole close reverts, without a reason, when that wallet can't receive one of them. Without it
 * the position closes and the assets wait in the contract for `positionWithdraw`.
 *
 * The liquidation fee always goes to whoever closes, so an ERC-223 fee that wallet can't receive
 * leaves no way to close from it.
 */
export function getPositionClosePayout(
  position: Pick<MarginPosition, "assets" | "assetAddresses"> & {
    order: Pick<LendingOrder, "liquidationRewardAsset" | "liquidationRewardAddress">;
  },
  { ownerCanReceive, closerCanReceive }: { ownerCanReceive: boolean; closerCanReceive: boolean },
): { autoWithdraw: boolean; feeBlocked: boolean } {
  const { liquidationRewardAsset: fee, liquidationRewardAddress } = position.order;
  const feeAddress = liquidationRewardAddress?.toLowerCase();
  const feeIsErc223 =
    feeAddress === fee.wrapped.address1.toLowerCase() &&
    feeAddress !== fee.wrapped.address0.toLowerCase();

  return {
    autoWithdraw: ownerCanReceive || !positionWithdrawDeliversErc223(position),
    feeBlocked: feeIsErc223 && !closerCanReceive,
  };
}
