import { Address, PublicClient, TransactionReceipt } from "viem";

const POLL_INTERVAL = 4000;
const GIVE_UP_AFTER = 5 * 60 * 1000;

/**
 * Waits until one of `getHashes()` is mined. A speed-up or cancellation gives a sent transaction a
 * second hash and either one can be mined, so every try asks for all of them. A missing receipt or
 * an RPC error says nothing about the transaction. Resolves to undefined after `giveUpAfter`, and
 * always asks once more first: a suspended page can wake up long past the deadline.
 */
export async function waitForSentTransaction({
  getHashes,
  publicClient,
  pollInterval = POLL_INTERVAL,
  giveUpAfter = GIVE_UP_AFTER,
}: {
  getHashes: () => Address[];
  publicClient: Pick<PublicClient, "getTransactionReceipt">;
  pollInterval?: number;
  giveUpAfter?: number;
}): Promise<TransactionReceipt | undefined> {
  const deadline = Date.now() + giveUpAfter;
  for (;;) {
    const isLastTry = Date.now() >= deadline;
    const receipts = await Promise.all(
      getHashes().map((hash) =>
        publicClient.getTransactionReceipt({ hash }).catch(() => undefined),
      ),
    );
    const mined = receipts.find(Boolean);
    if (mined) return mined;
    if (isLastTry) return undefined;
    await new Promise((resolve) => setTimeout(resolve, pollInterval));
  }
}
