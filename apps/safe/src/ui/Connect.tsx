import { useEffect, useRef } from "react";

import { Icon } from "./icons";
import { Badge } from "./parts";
import { useWallet } from "./wallet";

export function WalletList() {
  const { wallets, connect, error } = useWallet();
  return (
    <div className="stack">
      {wallets.map((w) => (
        <button key={w.id} type="button" className="wallet-row" onClick={() => void connect(w)}>
          {w.icon ? <img src={w.icon} alt="" width={24} height={24} /> : <Icon name="wallet" />}
          <strong>{w.name}</strong>
          <Badge tone="green">Detected</Badge>
        </button>
      ))}
      {wallets.length === 0 && (
        <p className="muted">
          No wallet found in this browser. Install MetaMask or Rabby, or open this page in the
          browser inside your wallet app.
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p className="alert info">
        <Icon name="info" size={18} />
        This app will never ask for a recovery phrase or private key.
      </p>
    </div>
  );
}

export function Connect() {
  const { connection } = useWallet();
  const was = useRef(connection);
  // Go back to where the person came from once the wallet connects.
  useEffect(() => {
    if (connection && !was.current)
      window.history.length > 1 ? window.history.back() : (window.location.hash = "#/");
  }, [connection]);
  return (
    <section className="card connect">
      <span className="tile green">
        <Icon name="shield" size={28} />
      </span>
      <h1>Connect to sign</h1>
      <p className="muted large">
        Choose the wallet that holds your owner key. A hardware wallet through MetaMask or Rabby is
        best.
      </p>
      <WalletList />
      <p className="muted">You can read and check proposals without connecting.</p>
    </section>
  );
}
