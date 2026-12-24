import Alert from "@repo/ui/alert";
import ExternalTextLink from "@repo/ui/external-text-link";
import Skeleton from "@repo/ui/skeleton";
import { useTranslations } from "next-intl";
import React from "react";
import { Address } from "viem";

import ScrollbarContainer from "@/components/atoms/ScrollbarContainer";
import Svg from "@/components/atoms/Svg";
import RecentTransaction from "@/components/common/RecentTransaction";
import { networkInfo } from "@/config/networks";
import getExplorerLink, { ExplorerLinkType } from "@/functions/getExplorerLink";
import { useAccountTransactionHistory } from "@/hooks/useAccountTransactionHistory";
import { DexChainId } from "@/sdk_bi/chains";
import { useRecentTransactionsStore } from "@/stores/useRecentTransactionsStore";

function SkeletonRow() {
  return (
    <div className="flex items-center gap-2 bg-tertiary-bg rounded-3 p-4 md:p-5">
      <Skeleton shape="circle" className="w-12 h-12 flex-shrink-0" />
      <div className="flex flex-col gap-2">
        <Skeleton className="w-[96px] h-4" />
        <Skeleton className="w-[192px] h-4" />
      </div>
    </div>
  );
}

/** Transactions tab of the wallet panel: the connected account's history on the current chain. */
export default function AccountTransactions({
  address,
  chainId,
}: {
  address: Address;
  chainId: DexChainId;
}) {
  const t = useTranslations("RecentTransactions");
  const clearTransactions = useRecentTransactionsStore((state) => state.clearTransactions);
  const {
    transactions,
    hasBrowserRecords,
    isSupported,
    isLoading,
    isError,
    hasChainData,
    truncated,
    hasUnlisted,
    refetch,
  } = useAccountTransactionHistory(address, chainId);
  const network = networkInfo[chainId].name;

  return (
    <div className="flex flex-col h-[476px] pb-3">
      {isError ? (
        <Alert
          className="mb-3 flex-shrink-0"
          type="error"
          text={
            <span role="alert">
              {t(hasChainData ? "history_refresh_error" : "history_error")}{" "}
              <button
                // A failed retry sets the error again, so its rejection needs no handling here.
                onClick={() => refetch().catch(() => undefined)}
                className="text-green hocus:text-green-hover duration-200"
              >
                {t("history_retry")}
              </button>
            </span>
          }
        />
      ) : (
        <p className="text-14 text-secondary-text mb-3">
          {t(isSupported ? "history_scope" : "history_unsupported", { network })}
        </p>
      )}

      {transactions.length > 0 && (
        <>
          <div className="flex justify-between items-center gap-2 mb-3">
            <span className="text-tertiary-text">
              {t("total_transactions")} {transactions.length}
              {truncated && "+"}
            </span>
            {hasBrowserRecords && (
              <button
                onClick={clearTransactions}
                className="border-transparent hocus:border-primary-border text-secondary-text hocus:text-primary-text flex items-center rounded-5 border text-14 py-1.5 pl-6 gap-2 pr-[18px] hocus:bg-white/20 duration-200 bg-quaternary-bg"
              >
                {t("clear_browser_records")}
                <Svg iconName="delete" />
              </button>
            )}
          </div>
          <ScrollbarContainer
            className="-mr-3 pr-3 md:-mr-3.5 md:pr-3.5"
            height="full"
            style={{ minHeight: 0 }}
          >
            <div className="flex flex-col gap-2 md:gap-3">
              {transactions.map((transaction) => (
                <RecentTransaction transaction={transaction} key={transaction.hash} />
              ))}
            </div>
          </ScrollbarContainer>
        </>
      )}

      {!transactions.length && isLoading && (
        <div
          role="status"
          aria-label={t("history_loading")}
          className="flex flex-col gap-2 md:gap-3"
        >
          <SkeletonRow />
          <SkeletonRow />
          <SkeletonRow />
        </div>
      )}

      {!transactions.length && !isLoading && (
        <div className="flex-grow flex items-center justify-center bg-empty-no-transactions bg-right-top bg-no-repeat -mx-4 px-4 lg:-mx-5 lg:px-5 max-md:bg-size-180">
          {!isError && (
            <span className="text-secondary-text text-center">
              {t(hasUnlisted ? "history_empty_unlisted" : "history_empty")}
            </span>
          )}
        </div>
      )}

      <ExternalTextLink
        className="mt-auto pt-3 self-start text-14"
        arrowSize={20}
        text={t("full_history_link")}
        href={getExplorerLink(ExplorerLinkType.ADDRESS, address, chainId)}
      />
    </div>
  );
}
