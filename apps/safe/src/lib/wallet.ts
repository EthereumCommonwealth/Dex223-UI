import { type Address, getAddress, type Hex, isAddress, isAddressEqual, numberToHex } from "viem";

import type { ChainId } from "../config/network";
import { hashTx, normalizeSignature, type SafeTx, typedData, verifySignatures } from "./safe";

interface Provider {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
  on?(event: string, listener: (value: unknown) => void): void;
  removeListener?(event: string, listener: (value: unknown) => void): void;
}

export interface Wallet {
  id: string;
  name: string;
  icon?: string;
  provider: Provider;
}

export interface Connection {
  wallet: Wallet;
  account: Address;
  chain: number;
}

export class WalletError extends Error {
  constructor(
    public readonly reason: "rejected" | "changed" | "mismatch" | "failed",
    message: string,
  ) {
    super(message);
    this.name = "WalletError";
  }
}

/** Wallets installed in this browser (EIP-6963), plus the old window.ethereum if nothing answers. */
export function watchWallets(onChange: (wallets: Wallet[]) => void): () => void {
  const found = new Map<string, Wallet>();
  const announce = (event: Event) => {
    const detail = (event as CustomEvent).detail as
      | { info?: { uuid?: unknown; name?: unknown; icon?: unknown }; provider?: Provider }
      | undefined;
    const { uuid, name, icon } = detail?.info ?? {};
    if (typeof uuid !== "string" || typeof name !== "string" || !detail?.provider) return;
    found.set(uuid, {
      id: uuid,
      name: name.slice(0, 40),
      provider: detail.provider,
      ...(typeof icon === "string" && icon.startsWith("data:image/") && { icon }),
    });
    onChange([...found.values()]);
  };
  window.addEventListener("eip6963:announceProvider", announce);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  const timer = setTimeout(() => {
    const legacy = (window as { ethereum?: Provider }).ethereum;
    if (found.size === 0 && legacy) {
      onChange([{ id: "legacy", name: "Browser wallet", provider: legacy }]);
    }
  }, 400);
  return () => {
    clearTimeout(timer);
    window.removeEventListener("eip6963:announceProvider", announce);
  };
}

/** Wallets reject with plain objects as well as with Error. */
const detailsOf = (error: unknown) =>
  (typeof error === "object" && error !== null ? error : {}) as {
    code?: unknown;
    message?: unknown;
  };

async function request<T>(wallet: Wallet, method: string, params?: unknown): Promise<T> {
  try {
    return (await wallet.provider.request({ method, ...(params ? { params } : {}) })) as T;
  } catch (error) {
    const { code, message } = detailsOf(error);
    if (code === 4001) throw new WalletError("rejected", "You rejected the request.");
    if (code === -32002) {
      throw new WalletError("failed", "Your wallet already has an open request. Finish it there.");
    }
    if (code === 4902) {
      throw new WalletError("failed", "Add this network to your wallet first, then try again.");
    }
    const text = typeof message === "string" && message ? message : "The wallet did not answer.";
    throw new WalletError("failed", text.slice(0, 200));
  }
}

const firstAccount = (accounts: unknown): Address | null => {
  const first: unknown = Array.isArray(accounts) ? accounts[0] : null;
  return typeof first === "string" && isAddress(first) ? getAddress(first) : null;
};

export async function connect(wallet: Wallet, silent = false): Promise<Connection | null> {
  const accounts = await request(wallet, silent ? "eth_accounts" : "eth_requestAccounts");
  const account = firstAccount(accounts);
  if (!account) {
    if (silent) return null;
    throw new WalletError("failed", "The wallet shared no Ethereum account.");
  }
  return { wallet, account, chain: Number(await request<Hex>(wallet, "eth_chainId")) };
}

export function watchConnection(wallet: Wallet, onChange: () => void): () => void {
  const { provider } = wallet;
  const events = ["accountsChanged", "chainChanged", "disconnect"];
  events.forEach((e) => provider.on?.(e, onChange));
  return () => events.forEach((e) => provider.removeListener?.(e, onChange));
}

export const switchChain = (wallet: Wallet, chain: ChainId) =>
  request(wallet, "wallet_switchEthereumChain", [{ chainId: numberToHex(chain) }]);

/** The wallet can change behind the page, so account and network are read again before each use. */
async function recheck({ wallet, account }: Connection, chain: ChainId) {
  const now = await connect(wallet, true);
  if (!now || !isAddressEqual(now.account, account) || now.chain !== chain) {
    throw new WalletError(
      "changed",
      "The account or network in your wallet changed. Check it and try again.",
    );
  }
}

/** Asks for a signature and accepts it only if it is this account's signature of this transaction. */
export async function signTx(connection: Connection, tx: SafeTx): Promise<Hex> {
  await recheck(connection, tx.chain);
  const raw = await request<unknown>(connection.wallet, "eth_signTypedData_v4", [
    connection.account,
    typedData(tx),
  ]);
  const signature = typeof raw === "string" ? normalizeSignature(raw) : null;
  const { valid } = await verifySignatures(
    hashTx(tx).safeTx,
    [connection.account],
    signature ? [signature] : [],
  );
  if (!signature || valid.length !== 1) {
    throw new WalletError(
      "mismatch",
      "The signature does not match this proposal, so it was discarded.",
    );
  }
  return signature;
}

export async function sendTx(
  connection: Connection,
  chain: ChainId,
  to: Address,
  data: Hex,
): Promise<Hex> {
  await recheck(connection, chain);
  const hash = await request<unknown>(connection.wallet, "eth_sendTransaction", [
    { from: connection.account, to, data, value: "0x0" },
  ]);
  if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) {
    throw new WalletError("failed", "The wallet did not return a transaction hash.");
  }
  return hash.toLowerCase() as Hex;
}
