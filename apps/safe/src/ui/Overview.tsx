import { useState } from "react";
import { type Address, formatEther, isAddressEqual } from "viem";

import { CHAINS } from "../config/chains";
import { CONTRACTS } from "../config/contracts";
import type { ChainId } from "../config/network";
import { explain, STATE_ABI } from "../lib/describe";
import { pinnedSafe } from "../lib/evaluate";
import { proposalHash } from "../lib/link";
import { read } from "../lib/rpc";
import { type SafeState, verifySignatures } from "../lib/safe";
import { loadAll, remove, type Saved } from "../lib/store";
import { Icon } from "./icons";
import {
  Badge,
  Button,
  Card,
  CheckList,
  CopyButton,
  FullAddress,
  Loading,
  NodeProblem,
  Notice,
  ownerName,
  short,
  StorageWarning,
  useLoad,
} from "./parts";
import { useWallet } from "./wallet";

function ProposalRow({
  saved,
  safe,
  onRemove,
}: {
  saved: Saved;
  safe: SafeState;
  onRemove: () => void;
}) {
  const { connection } = useWallet();
  const { proposal, id } = saved;
  const { nonce } = proposal.tx;
  const { data } = useLoad(() => verifySignatures(id, safe.owners, proposal.signatures), [id]);
  const explained = explain(proposal.tx, safe);
  const signers = data?.valid.map((s) => s.owner) ?? [];
  const isMe = (a: Address) => connection !== null && isAddressEqual(a, connection.account);
  const used = nonce < safe.nonce;
  const enough = signers.length >= safe.threshold;
  const [tone, status] = !explained.ok
    ? (["red", "Blocked"] as const)
    : used
      ? (["grey", "Number used"] as const)
      : enough
        ? (["green", nonce === safe.nonce ? "Fully signed" : "Signed, waiting"] as const)
        : safe.owners.some(isMe) && !signers.some(isMe)
          ? (["purple", "Your turn"] as const)
          : (["grey", "Needs signatures"] as const);
  return (
    <li className="proposal">
      <a href={proposalHash(proposal)}>
        <code className="number">#{String(nonce)}</code>
        <span className="grow">
          <strong>
            {explained.ok ? explained.description.title : "This proposal cannot be signed"}
          </strong>
          <small>
            {explained.ok ? explained.description.contract : explained.blocked.contract}
          </small>
        </span>
        <span className="count">
          {signers.length} of {safe.threshold}
        </span>
        <Badge tone={tone}>{status}</Badge>
        <Icon name="right" size={16} />
      </a>
      {used && (
        <Button look="outline" small onClick={onRemove} aria-label={`Remove proposal ${nonce}`}>
          Remove
        </Button>
      )}
    </li>
  );
}

function Controls({ chain, safe }: { chain: ChainId; safe: Address }) {
  const owned = CONTRACTS[chain].filter((c) => c.kind !== "token");
  const collectors = owned.filter((c) => c.kind === "collector").map((c) => c.address);
  const { data, error } = useLoad(
    () => Promise.all(owned.map((c) => read(chain, c.address, STATE_ABI, "owner"))),
    [chain],
  );
  return (
    <Card title="What this Safe controls">
      <ul className="rows">
        {owned.map((c, i) => {
          const owner = data?.[i];
          const mine = owner && isAddressEqual(owner, safe);
          const viaCollector = owner && collectors.some((a) => isAddressEqual(a, owner));
          return (
            <li key={c.address}>
              <span>{c.name}</span>
              {error ? (
                <Badge>Not checked</Badge>
              ) : !owner ? (
                <Badge>Checking</Badge>
              ) : mine ? (
                <Badge tone="green">Owned</Badge>
              ) : viaCollector ? (
                <Badge>Fee collector</Badge>
              ) : (
                <Badge>Not this Safe</Badge>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

const NoSafe = ({ chain }: { chain: ChainId }) => (
  <Notice
    icon="shield"
    title={`No Safe is published for ${CHAINS[chain].name} yet`}
    action={
      <a className="button primary" href="#/create">
        Create the Safe
      </a>
    }
  >
    Signing is off until the Safe exists and its address and owners are published in this app.
  </Notice>
);

export function Overview({ chain }: { chain: ChainId }) {
  const { connection } = useWallet();
  const { data: safe, error, loading, reload } = useLoad(() => pinnedSafe(chain), [chain]);
  const [saved, setSaved] = useState(loadAll);
  if (loading) return <Loading>Checking the Safe on every node</Loading>;
  if (error || safe === undefined) return <NodeProblem error={error} retry={reload} />;
  if (safe === null) return <NoSafe chain={chain} />;

  const mine = saved
    .filter(
      (s) => s.proposal.tx.chain === chain && isAddressEqual(s.proposal.tx.safe, safe.address),
    )
    .sort((a, b) => Number(a.proposal.tx.nonce - b.proposal.tx.nonce));
  const facts = [
    ["Signatures needed", `${safe.threshold} of ${safe.owners.length}`],
    ["Next number", `#${safe.nonce}`],
    ["Balance", `${formatEther(safe.balance)} ETH`],
    ["Contract", "Safe 1.4.1"],
  ];
  return (
    <>
      <StorageWarning />
      <section className={`card ${safe.ok ? "" : "danger"}`}>
        <div className="summary">
          <span className={`tile ${safe.ok ? "green" : "red"}`}>
            <Icon name={safe.ok ? "shield" : "warning"} size={28} />
          </span>
          <div className="grow">
            <h1>{safe.ok ? "This is the real protocol Safe" : "Do not use this Safe"}</h1>
            <FullAddress address={safe.address} />
          </div>
          <CopyButton look="outline" text={safe.address}>
            Copy address
          </CopyButton>
          {safe.ok && (
            <a className="button primary" href="#/new">
              New proposal
            </a>
          )}
        </div>
        {safe.ok && (
          <dl className="facts">
            {facts.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>
      <div className="columns">
        <div className="stack">
          {safe.ok && (
            <Card
              title="Proposals in this browser"
              aside={
                <a className="button secondary small" href="#/open">
                  Open a link
                </a>
              }
            >
              <p className="muted">Proposals travel by link. Nothing is stored on a server.</p>
              {mine.length === 0 ? (
                <p className="empty">
                  No proposals here yet. Open the link an owner sent you, or create a new proposal.
                </p>
              ) : (
                <ul className="proposals">
                  {mine.map((s) => (
                    <ProposalRow
                      key={s.id + s.proposal.signatures.length}
                      saved={s}
                      safe={safe}
                      onRemove={() => {
                        remove(s.id);
                        setSaved(loadAll());
                      }}
                    />
                  ))}
                </ul>
              )}
            </Card>
          )}
          <Card title="Safe checks">
            <CheckList checks={safe.checks} />
            {safe.ok && safe.nonce > 0n && (
              <p className="alert warn">
                <Icon name="warning" size={18} />
                <span>
                  This app never signs a delegatecall, the one kind of call that could hide a module
                  or an owner. If a proposal was ever signed in another app, check its{" "}
                  {String(safe.nonce)} past {safe.nonce === 1n ? "transaction" : "transactions"}{" "}
                  <a
                    href={`${CHAINS[chain].explorer}/address/${safe.address}`}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    on Etherscan
                  </a>
                  : in each execTransaction, operation has to be 0.
                </span>
              </p>
            )}
          </Card>
        </div>
        {safe.ok && (
          <aside className="stack">
            <Card title="Owners">
              <ul className="rows">
                {safe.owners.map((o) => (
                  <li key={o}>
                    <span className="person">
                      <strong>{ownerName(chain, o)}</strong>
                      <code>{short(o)}</code>
                    </span>
                    {connection && isAddressEqual(connection.account, o) && <Badge>You</Badge>}
                  </li>
                ))}
              </ul>
            </Card>
            <Controls chain={chain} safe={safe.address} />
          </aside>
        )}
      </div>
    </>
  );
}
