import { useQuery } from "@apollo/client";
import gql from "graphql-tag";
import { useMemo } from "react";
import { Address } from "viem";

import {
  AccountHistoryData,
  AccountHistoryKind,
  accountHistoryRows,
  HISTORY_PAGE_SIZE,
  mergeAccountHistory,
} from "@/functions/accountHistory";
import { chainToApolloClient } from "@/graphql/thegraph/apollo";
import { listedLogo, useTokenListLogos } from "@/hooks/useTokenListLogos";
import { ROUTER_ADDRESS } from "@/sdk_bi/addresses";
import { DexChainId } from "@/sdk_bi/chains";
import {
  GasFeeModel,
  IRecentTransaction,
  RecentTransactionStatus,
  RecentTransactionTitleTemplate,
  useRecentTransactionsStore,
} from "@/stores/useRecentTransactionsStore";

// Chains whose own exchange subgraph is live. BSC testnet's client points at Sepolia's subgraph and
// the other chains have none, so they would show another network's history or an error.
const HISTORY_CHAINS: DexChainId[] = [DexChainId.MAINNET, DexChainId.SEPOLIA];

const accountHistoryQuery = gql(`
  query AccountHistory($account: Bytes!, $first: Int!) {
    swaps(first: $first, orderBy: timestamp, orderDirection: desc, where: { origin: $account }) {
      id
      recipient
      pool { id }
      timestamp
      logIndex
      amount0
      amount1
      token0 { id symbol addressERC223 }
      token1 { id symbol addressERC223 }
      transaction { id }
    }
    mints(first: $first, orderBy: timestamp, orderDirection: desc, where: { origin: $account }) {
      id
      timestamp
      logIndex
      amount0
      amount1
      token0 { id symbol addressERC223 }
      token1 { id symbol addressERC223 }
      transaction { id }
    }
    burns(first: $first, orderBy: timestamp, orderDirection: desc, where: { origin: $account }) {
      id
      timestamp
      logIndex
      amount
      amount0
      amount1
      token0 { id symbol addressERC223 }
      token1 { id symbol addressERC223 }
      transaction {
        id
        collects {
          id
          logIndex
          amount0
          amount1
          pool {
            id
            token0 { id symbol addressERC223 }
            token1 { id symbol addressERC223 }
          }
        }
      }
    }
  }
`);

const templates = {
  swap: RecentTransactionTitleTemplate.SWAP,
  add: RecentTransactionTitleTemplate.ADD,
  remove: RecentTransactionTitleTemplate.REMOVE,
  collect: RecentTransactionTitleTemplate.COLLECT,
} as const satisfies Record<AccountHistoryKind, RecentTransactionTitleTemplate>;

const NO_RECORDS: IRecentTransaction[] = [];

const confirm = (record: IRecentTransaction, mined: IRecentTransaction): IRecentTransaction => ({
  ...record,
  hash: mined.hash,
  // The original was mined before its replacement, so it was neither cancelled nor repriced.
  replacement:
    mined.hash.toLowerCase() === record.hash.toLowerCase() ? record.replacement : undefined,
  // A transaction the subgraph has indexed did not fail and is no longer pending.
  status: RecentTransactionStatus.SUCCESS,
});

/**
 * The account's transactions for the wallet panel: what this browser recorded plus the swaps,
 * liquidity changes and fee collections found on the current chain.
 */
export function useAccountTransactionHistory(address: Address | undefined, chainId: DexChainId) {
  const recorded = useRecentTransactionsStore(
    (state) => (address && state.transactions[address]) || NO_RECORDS,
  );
  const logos = useTokenListLogos();
  const isSupported = HISTORY_CHAINS.includes(chainId);

  const { data, loading, error, refetch } = useQuery<AccountHistoryData>(accountHistoryQuery, {
    variables: { account: address?.toLowerCase(), first: HISTORY_PAGE_SIZE },
    skip: !address || !isSupported,
    client: chainToApolloClient[isSupported ? chainId : DexChainId.SEPOLIA],
    // Show what was read before at once, and read again each time the panel opens.
    fetchPolicy: "cache-and-network",
    notifyOnNetworkStatusChange: true,
  });

  const { rows, truncated, hasUnlisted } = useMemo(
    () =>
      data && address
        ? accountHistoryRows(data, [address.toLowerCase(), ROUTER_ADDRESS[chainId].toLowerCase()])
        : { rows: [], truncated: false, hasUnlisted: false },
    [address, chainId, data],
  );

  const transactions = useMemo(() => {
    const onChain = rows.map((row) => ({
      id: row.hash as Address,
      hash: row.hash as Address,
      chainId,
      timestamp: row.timestamp,
      status: RecentTransactionStatus.SUCCESS,
      // Only pending transactions use gas and params (speed up, cancel); these are mined.
      gas: { model: GasFeeModel.LEGACY as const, gas: "0", gasPrice: "0" },
      params: undefined,
      title: {
        template: templates[row.kind],
        symbol0: row.token0.symbol,
        symbol1: row.token1.symbol,
        amount0: row.amount0,
        amount1: row.amount1,
        logoURI0: listedLogo(logos, row.token0.id, row.token0.addressERC223),
        logoURI1: listedLogo(logos, row.token1.id, row.token1.addressERC223),
      },
    }));

    return mergeAccountHistory<IRecentTransaction>(recorded, onChain, confirm);
  }, [chainId, logos, recorded, rows]);

  return {
    transactions,
    hasBrowserRecords: recorded.length > 0,
    isSupported,
    isLoading: loading,
    isError: Boolean(error) && !loading,
    /** What the last successful read returned is still listed, also when a later read fails. */
    hasChainData: Boolean(data),
    truncated,
    hasUnlisted,
    refetch,
  };
}
