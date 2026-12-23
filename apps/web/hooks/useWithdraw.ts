import { useCallback, useEffect, useMemo, useState } from "react";
import { Address, formatUnits, getAbiItem } from "viem";
import { useAccount, usePublicClient, useReadContract, useWalletClient } from "wagmi";

import {
  useWithdrawGasLimitStore,
  useWithdrawGasSettings,
} from "@/app/[locale]/add/stores/useRevokeGasSettings";
import { useRefreshDepositsDataStore } from "@/app/[locale]/portfolio/components/stores/useRefreshTableStore";
import { NONFUNGIBLE_POSITION_MANAGER_ABI } from "@/config/abis/nonfungiblePositionManager";
import { getTransactionWithRetries } from "@/functions/getTransactionWithRetries";
import { IIFE } from "@/functions/iife";
import { waitForSentTransaction } from "@/functions/waitForSentTransaction";
import useDeepEffect from "@/hooks/useDeepEffect";
import addToast from "@/other/toast";
import { Currency } from "@/sdk_bi/entities/currency";
import { Standard } from "@/sdk_bi/standard";
import { useGlobalBlockNumber } from "@/shared/hooks/useGlobalBlockNumber";
import {
  RecentTransactionTitleTemplate,
  stringifyObject,
  useRecentTransactionsStore,
} from "@/stores/useRecentTransactionsStore";
import { useRevokeStatusStore } from "@/stores/useRevokeStatusStore";

import { AllowanceStatus } from "./useAllowance";
import useCurrentChainId from "./useCurrentChainId";

const useWithdrawParams = ({
  token,
  contractAddress,
  amountToWithdraw,
}: {
  token: Currency | undefined;
  contractAddress: Address | undefined;
  amountToWithdraw: bigint | undefined;
}) => {
  const { address } = useAccount();

  return useMemo(() => {
    if (!contractAddress || !token || !address || amountToWithdraw === undefined) return {};

    const params = {
      account: address as Address,
      abi: NONFUNGIBLE_POSITION_MANAGER_ABI,
      functionName: "withdraw" as "withdraw",
      address: contractAddress,
      args: [token.wrapped.address1 as Address, address as Address, amountToWithdraw] as [
        Address,
        Address,
        bigint,
      ],
    };

    return { params };
  }, [token, address, contractAddress, amountToWithdraw]);
};

const WITHDRAW_DEFAULT_GAS_LIMIT = BigInt(50000);
const NONCE_LOOKUP_TIMEOUT = 5000;
export function useWithdrawEstimatedGas({
  token,
  contractAddress,
}: {
  token: Currency | undefined;
  contractAddress: Address | undefined;
}) {
  const { setEstimatedGas } = useWithdrawGasLimitStore();
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { params } = useWithdrawParams({ token, contractAddress, amountToWithdraw: BigInt(0) });

  useDeepEffect(() => {
    IIFE(async () => {
      if (!params || !address) {
        setEstimatedGas(WITHDRAW_DEFAULT_GAS_LIMIT);
        console.log("Can't estimate gas");
        return;
      }

      try {
        // const estimated = await publicClient?.estimateContractGas(params as any);

        // if (estimated) {
        //   setEstimatedGas(estimated + BigInt(10000));
        // } else {
        setEstimatedGas(WITHDRAW_DEFAULT_GAS_LIMIT);
        // }
      } catch (e) {
        console.log(e);
        setEstimatedGas(WITHDRAW_DEFAULT_GAS_LIMIT);
      }
    });
  }, [publicClient, address, params]);
}

export default function useWithdraw({
  token,
  contractAddress,
}: {
  token: Currency | undefined;
  contractAddress: Address | undefined;
}) {
  const { status, setStatus } = useRevokeStatusStore();

  const { address } = useAccount();
  const chainId = useCurrentChainId();
  const [hash, setHash] = useState<string | undefined>(undefined);

  const publicClient = usePublicClient();
  const { data: walletClient } = useWalletClient();

  const { addRecentTransaction } = useRecentTransactionsStore();

  const currentDeposit = useReadContract({
    address: contractAddress,
    abi: NONFUNGIBLE_POSITION_MANAGER_ABI,
    functionName: "depositedTokens",
    args: address && token && [address, token.wrapped.address1 as Address],
    query: {
      enabled: Boolean(address) && token?.isToken && Boolean(token?.address1),
    },
  });

  const amountToWithdraw = currentDeposit.data;

  const { blockNumber } = useGlobalBlockNumber();

  useEffect(() => {
    currentDeposit.refetch();
  }, [currentDeposit, blockNumber]);

  const { gasSettings, customGasLimit, gasModel } = useWithdrawGasSettings();
  const { params } = useWithdrawParams({ token, contractAddress, amountToWithdraw });
  const { setRefreshDepositsTrigger } = useRefreshDepositsDataStore();

  const writeTokenWithdraw = useCallback(
    async (customAmount?: bigint) => {
      if (
        !amountToWithdraw ||
        !contractAddress ||
        !token ||
        !walletClient ||
        !address ||
        !chainId ||
        !publicClient ||
        !token.isToken
      ) {
        return;
      }

      const amount = customAmount ?? amountToWithdraw;
      // The contract reads a zero amount as "withdraw the whole deposit".
      if (!params || amount === BigInt(0)) return;

      setStatus(AllowanceStatus.PENDING);

      const [tokenAddress, recipient] = params.args;
      const withdrawParams = {
        ...params,
        args: [tokenAddress, recipient, amount] as [Address, Address, bigint],
      };
      try {
        const estimatedGas = await publicClient.estimateContractGas(withdrawParams);
        const gasToUse = customGasLimit ? customGasLimit : estimatedGas + BigInt(10000); // set custom gas here if user changed it

        const { request } = await publicClient.simulateContract({
          ...withdrawParams,
          ...gasSettings,
          gas: gasToUse,
        });

        const hash = await walletClient.writeContract(request);
        setHash(hash);
        setStatus(AllowanceStatus.LOADING);

        // Only Speed Up needs the nonce, and the lookup can take minutes. The withdrawal belongs in the
        // history without it too.
        const lookup = getTransactionWithRetries({ hash, publicClient }).catch(() => undefined);
        const transaction = await Promise.race([
          lookup,
          new Promise<undefined>((resolve) => setTimeout(resolve, NONCE_LOOKUP_TIMEOUT)),
        ]);

        const nonce = transaction?.nonce;

        addRecentTransaction(
          {
            hash,
            nonce,
            chainId,
            gas: {
              ...stringifyObject({ ...gasSettings, model: gasModel }),
              gas: gasToUse.toString(),
            },
            params: {
              ...stringifyObject(withdrawParams),
              abi: [getAbiItem({ name: "withdraw", abi: NONFUNGIBLE_POSITION_MANAGER_ABI })],
            },
            title: {
              symbol: token.symbol!,
              template: RecentTransactionTitleTemplate.WITHDRAW,
              amount: formatUnits(amount, token.decimals),
              logoURI: token?.logoURI || "/images/tokens/placeholder.svg",
              standard: Standard.ERC223,
            },
          },
          address,
        );
        if (nonce === undefined) {
          lookup.then((found) => {
            if (!found) return;
            useRecentTransactionsStore
              .getState()
              .updateTransactionNonce(hash, found.nonce, address);
          });
        }

        // A speed-up or cancellation replaces the hash in the history and keeps the first as the id.
        const getEntry = () =>
          useRecentTransactionsStore.getState().transactions[address]?.find((tx) => tx.id === hash);
        // It can happen more than once, and any of them can be the one that is mined.
        const replacements = new Map<Address, "repriced" | "cancelled" | undefined>([
          [hash, undefined],
        ]);
        const receipt = await waitForSentTransaction({
          getHashes: () => {
            const entry = getEntry();
            if (entry && entry.hash !== hash) replacements.set(entry.hash, entry.replacement);
            return [...replacements.keys()];
          },
          publicClient,
        });

        if (!receipt) {
          setStatus(AllowanceStatus.INITIAL);
          addToast(
            "Withdrawal sent but not confirmed. Check it in your wallet before withdrawing again.",
            "error",
          );
          return;
        }

        if (replacements.get(receipt.transactionHash) === "cancelled") {
          setStatus(AllowanceStatus.INITIAL);
          addToast("Withdrawal canceled", "info");
          return;
        }

        // A reverted transaction still produces a receipt; without checking it a
        // failed withdrawal was shown to the user as successful.
        if (receipt.status !== "success") {
          setStatus(AllowanceStatus.INITIAL);
          addToast("Withdraw failed", "error");
          return;
        }

        setStatus(AllowanceStatus.SUCCESS);
        setRefreshDepositsTrigger(true);
      } catch (e) {
        console.log(e);
        setStatus(AllowanceStatus.INITIAL);
        addToast((e as any).toString(), "error");
      }
    },
    [
      amountToWithdraw,
      contractAddress,
      token,
      walletClient,
      address,
      chainId,
      publicClient,
      setStatus,
      params,
      customGasLimit,
      gasSettings,
      addRecentTransaction,
      gasModel,
      setRefreshDepositsTrigger,
    ],
  );

  return {
    withdrawHash: hash,
    withdrawStatus: status,
    withdrawHandler: writeTokenWithdraw,
    currentDeposit: currentDeposit.data,
  };
}
