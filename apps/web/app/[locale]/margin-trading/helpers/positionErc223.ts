import { BaseError, ContractFunctionRevertedError } from "viem";

import type { LendingOrder, MarginPosition } from "@/app/[locale]/margin-trading/types";
import { getMarginRevertCode } from "@/functions/marginRevert";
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
 * The liquidation fee always goes to whoever closes, so an ERC-223 fee that wallet can't receive
 * leaves no way to close from it.
 */
export function isClosingFeeBlocked(
  order: Pick<LendingOrder, "liquidationRewardAsset" | "liquidationRewardAddress">,
  closerCanReceive: boolean,
): boolean {
  return (
    isErc223Address(order.liquidationRewardAddress, order.liquidationRewardAsset) &&
    !closerCanReceive
  );
}

type Simulation = { status: "pending" | "error" | "success"; error: unknown };

/**
 * An execution revert without one of the margin module's codes. viem also words an RPC node's
 * internal error as a revert, with that error as the reason. A revert with data (a wallet can refuse
 * a token with a reason of its own) is real; without data the reason has to name a revert.
 */
export function isUnexplainedRevert({ status, error }: Simulation): boolean {
  if (status !== "error" || !(error instanceof BaseError) || getMarginRevertCode(error)) {
    return false;
  }
  const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
  if (!(revert instanceof ContractFunctionRevertedError)) return false;
  const hasData = Boolean(revert.data || revert.signature);
  return hasData || !revert.reason || /revert/i.test(revert.reason);
}

/**
 * How to send `positionClose`, from simulating it both ways.
 *
 * With `autoWithdraw` the contract also transfers the remaining assets to the position's owner, and
 * the whole close reverts, without a reason, when that wallet can't receive one of them (ERC-223 to
 * a smart account). Without it the position closes and the assets wait in the contract for
 * `positionWithdraw`. The contract is asked, because which assets are left depends on what it sells
 * to cover the debt.
 *
 * That is only safe when the owner can make the wallet able to receive them later, by switching a
 * smart account (EIP-7702) back. A contract wallet such as a Safe can't: its assets would be stuck,
 * because a closed position can no longer be swapped either. Its close keeps failing instead.
 *
 * `undefined` until that is known.
 */
export function pickAutoWithdraw(
  withdrawing: Simulation,
  keeping: Simulation,
  ownerCanSwitchBack: boolean | undefined,
): boolean | undefined {
  if (withdrawing.status === "pending") return undefined;
  if (!isUnexplainedRevert(withdrawing)) return true;
  if (ownerCanSwitchBack === false) return true;
  if (ownerCanSwitchBack === undefined || keeping.status === "pending") return undefined;
  // Sending the assets is known to fail, so only a close that fails the same way both times goes
  // back to it. After a failed request, or a margin code, the close itself reports the reason.
  return isUnexplainedRevert(keeping);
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
