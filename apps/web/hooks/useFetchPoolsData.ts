import { useLazyQuery } from "@apollo/client";
import gql from "graphql-tag";
import { useCallback, useMemo } from "react";
import { Address } from "viem";
import { usePublicClient } from "wagmi";
import { readContracts } from "wagmi/actions";

import { POOL_STATE_ABI } from "@/config/abis/poolState";
import { config } from "@/config/wagmi/config";
import { apolloClient } from "@/graphql/thegraph/apollo";
import { ZERO_ADDRESS } from "@/hooks/useCollectFees";
import { FeeAmount } from "@/sdk_bi/constants";
import { Currency } from "@/sdk_bi/entities/currency";
import { Pool } from "@/sdk_bi/entities/pool";

// No nested `ticks` here. Quotes come from each pool's own quoteSwap on-chain, so nothing in the
// app walks the tick list. The subgraph returns at most 100 nested rows by default, and burned
// ticks stay stored with zero liquidityNet, so a busy pool's list comes back incomplete; an
// incomplete list fails the ZERO_NET check in TickList and the pool would read as INVALID
// (bounty #177).
const POOL_QUERY = gql`
  query PoolsState($addresses: [ID!]) {
    pools(where: { id_in: $addresses }) {
      id
      liquidity
      tick
      sqrtPrice
    }
  }
`;

export const useFetchPoolData = (chainId: number) => {
  const _apolloClient = useMemo(() => {
    return apolloClient(chainId);
  }, [chainId]);

  const [triggerQuery] = useLazyQuery(POOL_QUERY, {
    client: _apolloClient,
  });

  const publicClient = usePublicClient({ chainId });

  // Fallback when the subgraph is unavailable (Studio rate-limits often): read the pool's state
  // straight from the chain. There are no ticks here, which quoting does not need, since quotes
  // come from the pool's own quoteSwap.
  const readPoolOnChain = useCallback(
    async (address: Address, token0: Currency, token1: Currency, tier: FeeAmount) => {
      if (!publicClient) {
        throw new Error("No RPC client for the pool fallback");
      }

      const code = await publicClient.getCode({ address });
      if (!code || code === "0x") {
        return null;
      }

      const [slot0, liquidity] = await Promise.all([
        publicClient.readContract({ address, abi: POOL_STATE_ABI, functionName: "slot0" }),
        publicClient.readContract({ address, abi: POOL_STATE_ABI, functionName: "liquidity" }),
      ]);
      const [sqrtPriceX96, tick] = slot0;

      if (!sqrtPriceX96) {
        return null;
      }

      return new Pool(
        token0,
        token1,
        tier,
        sqrtPriceX96.toString(),
        liquidity.toString(),
        tick,
        [],
      );
    },
    [publicClient],
  );

  return useCallback(
    async (key: string, address: Address, token0: Currency, token1: Currency, tier: FeeAmount) => {
      try {
        if (address === ZERO_ADDRESS) {
          return null;
        }
        const queryResult = await triggerQuery({
          variables: { addresses: [address.toLowerCase()] },
        });

        // A failed query (rate limit, network) must not read as "pool does not exist". Ask the
        // chain instead.
        if (queryResult.error || !queryResult.data) {
          return await readPoolOnChain(address, token0, token1, tier);
        }

        const poolGqlData = queryResult.data?.pools?.[0];
        if (!poolGqlData) {
          // Not in the subgraph, which can lag behind the chain. The chain has the final word.
          return await readPoolOnChain(address, token0, token1, tier);
        }

        let pool: Pool | null;
        try {
          const sqrtPriceX96 = BigInt(poolGqlData.sqrtPrice);
          if (!sqrtPriceX96) {
            return null;
          }

          // Built without ticks, like readPoolOnChain (see POOL_QUERY).
          pool = new Pool(
            token0,
            token1,
            tier,
            sqrtPriceX96.toString(),
            BigInt(poolGqlData.liquidity).toString(),
            Number(poolGqlData.tick),
            [],
          );
        } catch (subgraphErr) {
          // Subgraph data the SDK refuses must not mark an existing pool INVALID, which would drop
          // it from routing. Read the pool from the chain instead.
          console.error("Subgraph pool data rejected, reading the pool on-chain:", subgraphErr);
          pool = await readPoolOnChain(address, token0, token1, tier);
        }

        return pool;
      } catch (err: any) {
        console.error("Error fetching pool data:", err);
        throw new Error(err.message || "Unknown error");
      }
    },
    [readPoolOnChain, triggerQuery],
  );
};
