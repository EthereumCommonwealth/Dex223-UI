import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";

import {
  connect as connectWallet,
  type Connection,
  type Wallet,
  WalletError,
  watchConnection,
  watchWallets,
} from "../lib/wallet";

interface WalletState {
  wallets: Wallet[];
  connection: Connection | null;
  connect: (wallet: Wallet) => Promise<void>;
  disconnect: () => void;
  error: string | null;
}

const Context = createContext<WalletState | null>(null);

export function useWallet() {
  const state = useContext(Context);
  if (!state) throw new Error("useWallet needs WalletProvider");
  return state;
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [connection, setConnection] = useState<Connection | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => watchWallets(setWallets), []);

  const wallet = connection?.wallet;
  useEffect(() => {
    if (!wallet) return;
    let live = true;
    const refresh = () =>
      void connectWallet(wallet, true).then(
        (next) => live && setConnection(next),
        () => live && setConnection(null),
      );
    const stop = watchConnection(wallet, refresh);
    return () => {
      live = false;
      stop();
    };
  }, [wallet]);

  const connect = useCallback(async (next: Wallet) => {
    setError(null);
    try {
      setConnection(await connectWallet(next));
    } catch (e) {
      setError(e instanceof WalletError ? e.message : "The wallet did not answer.");
    }
  }, []);
  const disconnect = useCallback(() => setConnection(null), []);

  return (
    <Context.Provider value={{ wallets, connection, connect, disconnect, error }}>
      {children}
    </Context.Provider>
  );
}
