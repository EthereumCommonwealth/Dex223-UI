import { useCallback } from "react";
import { getAbiItem, parseEventLogs, TransactionReceipt } from "viem";
import { useAccount, usePublicClient } from "wagmi";

import { toAssetAmounts } from "@/app/[locale]/margin-trading/helpers/positionErc223";
import useMarginGasEstimate from "@/app/[locale]/margin-trading/hooks/useMarginGasEstimate";
import useMarginWalletClient from "@/app/[locale]/margin-trading/hooks/useMarginWalletClient";
import {
  PositionCloseStatus,
  usePositionCloseStatusStore,
  useSubmittedCloseStore,
} from "@/app/[locale]/margin-trading/position/[id]/stores/usePositionCloseStatusStore";
import { MarginPosition } from "@/app/[locale]/margin-trading/types";
import { MARGIN_MODULE_ABI } from "@/config/abis/marginModule";
import { isMarginDeployed } from "@/config/modules";
import { getTransactionWithRetries } from "@/functions/getTransactionWithRetries";
import { getMinedRevert, isUserRejection, toMarginRevert } from "@/functions/marginRevert";
import useCurrentChainId from "@/hooks/useCurrentChainId";
import { MARGIN_TRADING_ADDRESS } from "@/sdk_bi/addresses";
import { useMarginRevertStore } from "@/stores/useMarginRevertStore";
import {
  GasFeeModel,
  RecentTransactionTitleTemplate,
  stringifyObject,
  useRecentTransactionsStore,
} from "@/stores/useRecentTransactionsStore";

export default function usePositionClose({
  position,
  autoWithdraw,
}: {
  position: MarginPosition;
  /** Also send the remaining assets to the owner; see getPositionClosePayout. */
  autoWithdraw: boolean;
}) {
  const chainId = useCurrentChainId();
  const { data: walletClient } = useMarginWalletClient("closePosition");
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { addRecentTransaction } = useRecentTransactionsStore();
  const setRevert = useMarginRevertStore((s) => s.setRevert);

  useMarginGasEstimate("closePosition", () => {
    return {
      abi: MARGIN_MODULE_ABI,
      address: MARGIN_TRADING_ADDRESS[chainId],
      functionName: "positionClose",
      args: [BigInt(position.id), autoWithdraw],
    };
  });

  const handlePositionClose = useCallback(async () => {
    // Never build a transaction against the zero address on chains without a margin deployment.
    if (!isMarginDeployed(chainId)) {
      return;
    }

    if (!walletClient || !publicClient || !address) {
      return;
    }

    const submitted = { positionId: position.id, autoWithdraw };
    useSubmittedCloseStore.getState().setSubmitted(submitted);
    // The stores are shared: once another close is submitted, this one must not write to them.
    const ifCurrent = (write: () => void) => {
      if (useSubmittedCloseStore.getState().submitted === submitted) write();
    };
    const store = usePositionCloseStatusStore.getState();
    const setStatus = (status: PositionCloseStatus) => ifCurrent(() => store.setStatus(status));

    setRevert("close", undefined);
    setStatus(PositionCloseStatus.INITIAL); // clears the hash of an earlier close
    setStatus(PositionCloseStatus.PENDING_CLOSE);

    const params = {
      abi: MARGIN_MODULE_ABI,
      address: MARGIN_TRADING_ADDRESS[chainId],
      functionName: "positionClose" as const,
      args: [BigInt(position.id), autoWithdraw] as const,
    };

    const readResult = async (receipt: TransactionReceipt) => {
      const { order } = position;
      const currencies = [...position.assets, order.baseAsset, order.liquidationRewardAsset];
      if (!autoWithdraw) {
        const read = { ...params, args: [BigInt(position.id)] as const };
        const [assets, balances] = await Promise.all([
          publicClient.readContract({
            ...read,
            functionName: "getPositionAssets",
            blockNumber: receipt.blockNumber,
          }),
          publicClient.readContract({
            ...read,
            functionName: "getPositionBalances",
            blockNumber: receipt.blockNumber,
          }),
        ]);
        return toAssetAmounts(
          assets.map((asset, i) => ({ address: asset, amount: balances[i] })),
          currencies,
        );
      }
      // The assets go to the owner, the liquidation fee to whoever closes.
      const isOwner = address.toLowerCase() === position.owner.toLowerCase();
      const sent = parseEventLogs({
        abi: MARGIN_MODULE_ABI,
        eventName: "PositionWithdrawal",
        logs: receipt.logs,
      }).map(({ args }) => ({ address: args.asset, amount: args.quantity }));
      return toAssetAmounts(
        [
          ...(isOwner ? sent : []),
          {
            address:
              order.liquidationRewardAddress ?? order.liquidationRewardAsset.wrapped.address0,
            amount: order.liquidationRewardAmount.value,
          },
        ],
        currencies,
      );
    };

    // Simulate first: a revert (MM29 not yet matured, MM30 liquidatable, MM31 holdings short of the
    // debt) shows its reason instead of the dialog failing silently.
    let closePositionHash;
    try {
      const { request } = await publicClient.simulateContract({ ...params, account: address });
      // useMarginWalletClient adds the gas settings and limit from the dialog.
      closePositionHash = await walletClient.writeContract({ ...request, account: undefined });
    } catch (error) {
      if (isUserRejection(error)) {
        setStatus(PositionCloseStatus.INITIAL);
      } else {
        ifCurrent(() => setRevert("close", toMarginRevert(error)));
        setStatus(PositionCloseStatus.ERROR_CLOSE);
      }
      return;
    }
    setStatus(PositionCloseStatus.LOADING_CLOSE);
    ifCurrent(() => store.setPositionCloseHash(closePositionHash));

    const transaction = await getTransactionWithRetries({
      hash: closePositionHash,
      publicClient,
    });

    const nonce = transaction.nonce;

    addRecentTransaction(
      {
        hash: closePositionHash,
        nonce,
        chainId,
        gas: {
          model: GasFeeModel.EIP1559,
          gas: "0",
          maxFeePerGas: undefined,
          maxPriorityFeePerGas: undefined,
        },
        params: {
          ...stringifyObject(params),
          abi: [getAbiItem({ name: "positionClose", abi: MARGIN_MODULE_ABI })],
        },
        title: {
          template: RecentTransactionTitleTemplate.CLOSE_MARGIN_POSITION,
          symbol: position.loanAsset.symbol!,
          positionId: position.id,
          logoURI: position.loanAsset?.logoURI || "/images/tokens/placeholder.svg",
        },
      },
      address,
    );

    const receipt = await publicClient.waitForTransactionReceipt({ hash: closePositionHash });

    if (receipt.status === "success") {
      const assets = await readResult(receipt).catch(() => undefined);
      ifCurrent(() => {
        store.setStatus(PositionCloseStatus.SUCCESS);
        useSubmittedCloseStore.getState().setSubmitted({ ...submitted, assets });
      });
    } else {
      const revert = await getMinedRevert(publicClient, closePositionHash);
      ifCurrent(() => setRevert("close", revert));
      setStatus(PositionCloseStatus.ERROR_CLOSE);
    }

    return;
  }, [
    addRecentTransaction,
    address,
    autoWithdraw,
    chainId,
    position,
    publicClient,
    setRevert,
    walletClient,
  ]);

  return { handlePositionClose };
}
