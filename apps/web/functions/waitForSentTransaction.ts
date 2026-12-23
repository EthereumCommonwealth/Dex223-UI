import { Address, PublicClient, TransactionReceipt } from "viem";

const RETRY_DELAY = 5000;
const GIVE_UP_AFTER = 30 * 60 * 1000;

/**
 * Waits for a transaction that is already broadcast. A timeout or an RPC error says nothing about
 * whether it was mined, so keep asking. Rejects only after `giveUpAfter`, e.g. when it was dropped.
 */
export async function waitForSentTransaction({
  hash,
  publicClient,
  retryDelay = RETRY_DELAY,
  giveUpAfter = GIVE_UP_AFTER,
}: {
  hash: Address;
  publicClient: Pick<PublicClient, "waitForTransactionReceipt">;
  retryDelay?: number;
  giveUpAfter?: number;
}): Promise<TransactionReceipt> {
  const deadline = Date.now() + giveUpAfter;
  while (true) {
    try {
      return await publicClient.waitForTransactionReceipt({ hash });
    } catch (e) {
      console.log(e);
      if (Date.now() + retryDelay >= deadline) throw e;
      await new Promise((resolve) => setTimeout(resolve, retryDelay));
    }
  }
}
