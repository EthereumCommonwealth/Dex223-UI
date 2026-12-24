import { useEffect, useState } from "react";

import { CHAINS } from "../config/chains";
import type { ChainId } from "../config/network";
import { decodeProposal } from "../lib/link";
import { Connect } from "./Connect";
import { CreateSafe } from "./CreateSafe";
import { Icon } from "./icons";
import { NewProposal } from "./NewProposal";
import { OpenLink } from "./OpenLink";
import { Overview } from "./Overview";
import { Notice, ownerName, short } from "./parts";
import { Review } from "./Review";
import { useWallet, WalletProvider } from "./wallet";

const useHash = () => {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const update = () => {
      setHash(window.location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return hash;
};

const NAV = [
  ["#/", "Overview"],
  ["#/new", "New proposal"],
  ["#/open", "Open a link"],
] as const;

function Shell() {
  const hash = useHash();
  const [picked, setPicked] = useState<ChainId>(1);
  const { connection, disconnect } = useWallet();

  const isProposal = hash.startsWith("#/p/");
  const proposal = isProposal ? decodeProposal(hash.slice(4)) : null;
  const chain = proposal?.tx.chain ?? picked;
  const name = connection && ownerName(chain, connection.account);

  // Leaving a proposal keeps its network selected.
  useEffect(() => setPicked(chain), [chain]);

  const page = isProposal ? (
    proposal ? (
      <Review key={hash} proposal={proposal} />
    ) : (
      <Notice icon="info" tone="red" title="This link is damaged">
        It is incomplete or was changed. Ask for a new copy.
      </Notice>
    )
  ) : hash === "#/new" ? (
    <NewProposal key={chain} chain={chain} />
  ) : hash === "#/open" ? (
    <OpenLink />
  ) : hash === "#/create" ? (
    <CreateSafe key={chain} chain={chain} />
  ) : hash === "#/connect" ? (
    <Connect />
  ) : (
    <Overview key={chain} chain={chain} />
  );

  return (
    <>
      <header>
        <a className="brand" href="#/" aria-label="DEX223 Protocol Safe, overview">
          <img src="/logo.svg" alt="" width={24} height={28} />
          <span>Protocol Safe</span>
        </a>
        <nav aria-label="Main">
          {NAV.map(([to, text]) => (
            <a key={to} href={to} aria-current={(hash || "#/") === to ? "page" : undefined}>
              {text}
            </a>
          ))}
        </nav>
        <div className="header-right">
          <label className="network">
            <span className="sr">Network</span>
            <select
              value={chain}
              disabled={isProposal && proposal !== null}
              onChange={(e) => setPicked(Number(e.target.value) as ChainId)}
            >
              {Object.entries(CHAINS).map(([id, c]) => (
                <option key={id} value={id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          {connection ? (
            <button className="account" type="button" onClick={disconnect} title="Disconnect">
              <Icon name="wallet" size={16} />
              {name && <span>{name}</span>}
              <code>{short(connection.account)}</code>
            </button>
          ) : (
            <a className="button primary small" href="#/connect">
              Connect
            </a>
          )}
        </div>
      </header>
      <main>
        {page}
        <footer>
          Runs entirely in your browser. No accounts, analytics or third-party scripts.
        </footer>
      </main>
    </>
  );
}

export const App = () => (
  <WalletProvider>
    <Shell />
  </WalletProvider>
);
