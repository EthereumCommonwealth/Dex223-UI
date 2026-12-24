import { useEffect, useState } from "react";
import { type Address, formatEther, getAddress, type Hex, isAddressEqual } from "viem";

import { CHAINS } from "../config/chains";
import { PINS } from "../config/network";
import { confirmsAddress } from "../lib/describe";
import { evaluate, type Ready, sameView } from "../lib/evaluate";
import { type Proposal, proposalHash } from "../lib/link";
import { getReceipt, NodesError, read, RevertError } from "../lib/rpc";
import { dryRunExecution, encodeExecution, EXECUTION_SUCCESS, hashTx, SAFE_ABI } from "../lib/safe";
import { find, forgetSent, loadAll, save } from "../lib/store";
import { sendTx, signTx, switchChain, WalletError } from "../lib/wallet";
import { WalletList } from "./Connect";
import { Icon } from "./icons";
import {
  Badge,
  Button,
  Card,
  CheckList,
  CopyButton,
  HashBox,
  ImpactBadge,
  Loading,
  NodeProblem,
  Notice,
  ownerName,
  short,
  StorageWarning,
  useLoad,
} from "./parts";
import { useWallet } from "./wallet";

const messageOf = (error: unknown) => {
  if (error instanceof WalletError) return error.message;
  if (error instanceof RevertError) {
    return `The full test run failed: ${error.reason}. Nothing was sent.`;
  }
  if (error instanceof NodesError) {
    return error.reason === "disagree"
      ? "The nodes gave different answers. One may be wrong, so nothing was sent."
      : "Fewer than two nodes answered, so nothing was sent. Try again.";
  }
  console.error(error);
  return "Something could not be checked, so nothing was sent. Try again.";
};

const Row = ({ name, children }: { name: string; children: React.ReactNode }) => (
  <div>
    <dt>{name}</dt>
    <dd>{children}</dd>
  </div>
);

function ExactCall({ ready }: { ready: Ready }) {
  const { tx } = ready.proposal;
  const about = ready.description ?? ready.blocked;
  return (
    <Card title={ready.description ? "Exact call" : "What was in the link"}>
      <dl className="call">
        <Row name="Contract">
          {about?.contract}
          <code className="address">{getAddress(tx.to)}</code>
        </Row>
        <Row name="Function">
          <code>{about?.signature}</code>
        </Row>
        {ready.description?.params.map((p) => (
          <Row key={p.name} name={p.name}>
            {p.value}
          </Row>
        ))}
        <Row name="ETH sent">{formatEther(tx.value)} ETH</Row>
      </dl>
      <details>
        <summary>Raw data</summary>
        <code className="raw">{tx.data}</code>
      </details>
    </Card>
  );
}

function Signers({ ready }: { ready: Ready }) {
  const { connection } = useWallet();
  const { safe, signatures, proposal } = ready;
  const enough = signatures.length >= safe.threshold;
  return (
    <>
      <div
        className="bars"
        role="img"
        aria-label={`${signatures.length} of ${safe.threshold} signatures`}
      >
        {Array.from({ length: safe.threshold }, (_, i) => (
          <span key={i} className={i < signatures.length ? "on" : ""} />
        ))}
      </div>
      <ul className="rows signers">
        {safe.owners.map((o) => {
          const signed = signatures.some((s) => isAddressEqual(s.owner, o));
          const me = connection && isAddressEqual(connection.account, o);
          return (
            <li key={o}>
              <span className={`tile round ${signed ? "green" : "grey"}`}>
                <Icon name={signed ? "check" : "wallet"} size={16} />
              </span>
              <span className="person">
                <strong>{ownerName(proposal.tx.chain, o)}</strong>
                <code>{short(o)}</code>
              </span>
              {signed ? (
                <Badge tone="green">Signed</Badge>
              ) : enough || ready.used ? (
                <Badge>Not needed</Badge>
              ) : me ? (
                <Badge tone="purple">Your turn</Badge>
              ) : (
                <Badge>Not yet</Badge>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** Follows a sent execution until the Safe's own success event is seen on two nodes. */
function Sent({
  ready,
  hash,
  onAgain,
  onExecuted,
}: {
  ready: Ready;
  hash: Hex;
  onAgain: () => void;
  onExecuted: () => void;
}) {
  const { tx } = ready.proposal;
  // used: whether the number is taken by now. Null when that could not be read.
  const [result, setResult] = useState<{
    ok: boolean;
    block: string;
    used: boolean | null;
  } | null>(null);
  const [trouble, setTrouble] = useState(false);
  const [after, setAfter] = useState<"match" | "differs" | "unknown" | null>(null);
  const change = ready.description?.change;

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let misses = 0;
    const poll = async () => {
      const receipt = await getReceipt(tx.chain, hash).then(
        (r) => {
          misses = 0;
          return r;
        },
        () => {
          misses++;
          return null;
        },
      );
      if (!live) return;
      setTrouble(misses >= 3);
      if (!receipt) {
        timer = setTimeout(() => void poll(), 4000);
        return;
      }
      const ok =
        BigInt(receipt.status) === 1n &&
        receipt.logs.some(
          (l) =>
            isAddressEqual(l.address, tx.safe) &&
            l.topics[0] === EXECUTION_SUCCESS &&
            l.topics[1] === ready.hashes.safeTx.toLowerCase(),
        );
      // Someone else may have executed the same proposal first, which makes this copy fail.
      const used = ok
        ? true
        : await read(tx.chain, tx.safe, SAFE_ABI, "nonce").then(
            (nonce) => nonce > tx.nonce,
            () => null,
          );
      if (!live) return;
      setResult({ ok, used, block: Number(receipt.blockNumber).toLocaleString("en-US") });
      if (ok) onExecuted();
      if (ok && change) {
        const value = await change.read().catch(() => null);
        if (live)
          setAfter(value === null ? "unknown" : value === change.after ? "match" : "differs");
      }
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // The proposal behind a hash never changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hash]);

  const link = (
    <a
      className="button outline"
      href={`${CHAINS[tx.chain].explorer}/tx/${hash}`}
      target="_blank"
      rel="noreferrer noopener"
    >
      View on Etherscan
    </a>
  );
  if (!result) {
    return (
      <Card title="Waiting for the network">
        <p className="muted" role="status">
          Sent as <code>{`${hash.slice(0, 10)}…${hash.slice(-4)}`}</code>. If you sped it up or
          canceled it in your wallet, check there for the new one.
        </p>
        {trouble && (
          <p className="alert warn" role="status">
            <Icon name="warning" size={18} />
            The nodes are not answering, so this page cannot tell whether it ran.
          </p>
        )}
        {link}
        <Button look="secondary" onClick={onAgain}>
          Check the proposal again
        </Button>
      </Card>
    );
  }
  return (
    <Card title={result.ok ? "Done" : "Your transaction failed"}>
      <CheckList
        checks={[
          result.ok
            ? {
                state: "pass",
                title: `Executed in block ${result.block}`,
                detail: "The Safe itself reported success.",
              }
            : {
                state: "fail",
                title: `Failed in block ${result.block}`,
                detail:
                  result.used === null
                    ? "Whether the proposal ran another way could not be read. Check before trying again."
                    : result.used
                      ? `Number ${tx.nonce} was used by another transaction, maybe this same proposal sent by someone else. Check the Safe on Etherscan before proposing it again.`
                      : "This transaction changed nothing, and the proposal can still be executed.",
              },
          ...(after === "match" && change
            ? [
                {
                  state: "pass" as const,
                  title: "Result confirmed",
                  detail: `The contract now reads: ${change.after.replace("\n", " ")}`,
                },
              ]
            : after
              ? [
                  {
                    state: "warn" as const,
                    title:
                      after === "differs"
                        ? "The value is not what was expected"
                        : "Result not read",
                    detail: "Check the contract before relying on this change.",
                  },
                ]
              : []),
        ]}
      />
      {link}
      {!result.ok && (
        <Button look="secondary" onClick={onAgain}>
          Check the proposal again
        </Button>
      )}
    </Card>
  );
}

type Step = { at: "idle" } | { at: "wallet" } | { at: "checking" } | { at: "error"; text: string };

function Panel({
  ready,
  reload,
  onChanged,
  onExecuted,
}: {
  ready: Ready;
  reload: () => void;
  /** The chain moved since the owner read the page: show it again instead of opening the wallet. */
  onChanged: () => void;
  onExecuted: () => void;
}) {
  const { proposal, safe, signatures, description, hashes } = ready;
  const { tx } = proposal;
  const { connection, disconnect } = useWallet();
  const [step, setStep] = useState<Step>({ at: "idle" });
  const [agreed, setAgreed] = useState(false);
  const [typed, setTyped] = useState<string[]>([]);
  const [sent, setSent] = useState<Hex | null>(() =>
    ready.used ? null : (find(hashes.safeTx)?.sent ?? null),
  );

  if (sent) {
    return (
      <Sent
        ready={ready}
        hash={sent}
        onExecuted={onExecuted}
        onAgain={() => {
          forgetSent(hashes.safeTx);
          setSent(null);
          reload();
        }}
      />
    );
  }

  const account = connection?.account;
  const isOwner = account !== undefined && safe.owners.some((o) => isAddressEqual(o, account));
  const signed = account !== undefined && signatures.some((s) => isAddressEqual(s.owner, account));
  const wrongChain = connection !== null && connection.chain !== tx.chain;
  const enough = signatures.length >= safe.threshold;
  const confirm = description?.confirm ?? [];
  const typedOk = confirm.every((c, i) => confirmsAddress(typed[i] ?? "", c.address));

  const verified = signatures.map((s) => s.signature);
  const link = () =>
    `${window.location.origin}${window.location.pathname}${proposalHash({
      tx,
      signatures: verified,
    })}`;

  const sign = async () => {
    if (!connection) return;
    setStep({ at: "checking" });
    try {
      // The chain may have moved since the page loaded, so everything is checked once more.
      const fresh = await evaluate(proposal);
      if (fresh.kind !== "ready" || !fresh.canSign || !sameView(ready, fresh)) {
        onChanged();
        return;
      }
      setStep({ at: "wallet" });
      const signature = await signTx(connection, tx);
      const saved = save({ tx, signatures: [...verified, signature] });
      window.location.hash = proposalHash(saved.proposal);
    } catch (error) {
      setStep({ at: "error", text: messageOf(error) });
    }
  };

  const execute = async () => {
    if (!connection) return;
    setStep({ at: "checking" });
    try {
      const fresh = await evaluate(proposal);
      if (fresh.kind !== "ready" || !fresh.canExecute || !sameView(ready, fresh)) {
        onChanged();
        return;
      }
      const data = encodeExecution(tx, fresh.signatures, fresh.safe.threshold);
      await dryRunExecution(tx, connection.account, data);
      setStep({ at: "wallet" });
      const hash = await sendTx(connection, tx.chain, tx.safe, data);
      save({ tx, signatures: verified }, hash);
      setSent(hash);
    } catch (error) {
      setStep({ at: "error", text: messageOf(error) });
    }
  };

  if (step.at === "wallet" && !enough) {
    return (
      <Card title="Compare in your wallet">
        <p className="muted">
          Your wallet is asking you to sign. Confirm there only if it shows these same values. If
          anything differs, reject it.
        </p>
        <HashBox title="Message hash" value={hashes.message} main />
        <HashBox title="Domain hash" value={hashes.domain} />
        <Button disabled>Waiting for your wallet</Button>
        <p className="muted small-text">
          No hash in your wallet? Check that the Safe address and the data match this page.
        </p>
      </Card>
    );
  }

  const busy = step.at === "checking" || step.at === "wallet";
  const problem = step.at === "error" && (
    <p className="error" role="alert">
      {step.text}
    </p>
  );
  const share = signatures.length > 0 && !ready.used && (
    <CopyButton look={enough ? "outline" : signed ? "primary" : "outline"} text={link()}>
      Copy link
    </CopyButton>
  );

  let body: React.ReactNode;
  if (ready.used) {
    body = (
      <p className="muted">Number {String(tx.nonce)} was already used, so nothing can be signed.</p>
    );
  } else if (!ready.canSign) {
    body = <Button disabled>{enough ? "Execute" : "Sign proposal"}</Button>;
  } else if (!connection) {
    body = (
      <>
        <p className="muted">
          {enough ? "Connect any wallet to execute." : "Connect your owner wallet to sign."}
        </p>
        <WalletList />
      </>
    );
  } else if (wrongChain && (isOwner || enough)) {
    body = (
      <>
        <p className="alert warn">
          <Icon name="warning" size={18} />
          Your wallet is on another network. This proposal belongs to {CHAINS[tx.chain].name}.
        </p>
        <Button
          look="secondary"
          onClick={() =>
            void switchChain(connection.wallet, tx.chain).then(
              () => setStep({ at: "idle" }),
              (error: unknown) => setStep({ at: "error", text: messageOf(error) }),
            )
          }
        >
          Switch to {CHAINS[tx.chain].name}
        </Button>
      </>
    );
  } else if (enough) {
    body = ready.canExecute ? (
      <>
        <p className="muted">
          Anyone can send this transaction and pay its gas. The full transaction is test-run once
          more before your wallet opens.
        </p>
        <Button disabled={busy} onClick={() => void execute()}>
          {step.at === "checking"
            ? "Checking"
            : step.at === "wallet"
              ? "Confirm in your wallet"
              : "Execute"}
        </Button>
      </>
    ) : (
      <p className="muted">Fully signed. It can run after the earlier numbers.</p>
    );
  } else if (signed) {
    body = (
      <p className="muted">
        You signed. Your signature was checked and added to the link. Send the link to the next
        owner.
      </p>
    );
  } else if (!isOwner) {
    body = (
      <>
        <p className="alert warn">
          <Icon name="warning" size={18} />
          This wallet is not an owner. You can read and check everything, but not sign.
        </p>
        <Button look="secondary" onClick={disconnect}>
          Use another wallet
        </Button>
      </>
    );
  } else {
    body = (
      <>
        {confirm.map((c, i) => (
          <label className="field" key={c.label}>
            <span>{c.label}</span>
            <input
              value={typed[i] ?? ""}
              maxLength={60}
              className="mono"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => {
                const { value } = e.target;
                setTyped((old) => confirm.map((_, j) => (j === i ? value : (old[j] ?? ""))));
              }}
            />
            <small>
              Ask the owner who proposed this for the address, by voice or video. Type its first 8
              and last 8 characters after 0x. Do not copy them from this page.
            </small>
          </label>
        ))}
        <label className="agree">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />I
          read what changes and I agree with it.
        </label>
        <Button disabled={!agreed || !typedOk || busy} onClick={() => void sign()}>
          {busy ? "Checking" : "Sign proposal"}
        </Button>
        <p className="muted small-text">Signing is free and sends nothing to the chain.</p>
      </>
    );
  }

  return (
    <Card
      title={
        ready.canExecute
          ? "Ready to execute"
          : enough && !ready.used
            ? "Fully signed"
            : signed
              ? "You signed"
              : "Signatures"
      }
    >
      <Signers ready={ready} />
      <hr />
      {body}
      {share}
      {problem}
    </Card>
  );
}

function CancelCard({ ready }: { ready: Ready }) {
  const { tx } = ready.proposal;
  const isEmpty = isAddressEqual(tx.to, tx.safe) && tx.data === "0x";
  if (ready.used || isEmpty || ready.signatures.length === 0) return null;
  const cancellation: Proposal = {
    tx: { ...tx, to: tx.safe, value: 0n, data: "0x", operation: 0 },
    signatures: [],
  };
  return (
    <Card title="Changed your mind?">
      <p className="muted">
        A signed proposal stays valid until its number is used. A cancellation is an empty
        transaction with the same number. Once {ready.safe.threshold} owners sign and execute it,
        this proposal can never run.
      </p>
      <a className="button danger" href={proposalHash(cancellation)}>
        Create cancellation
      </a>
    </Card>
  );
}

const Value = ({ children }: { children: string }) => (
  <strong className={children.includes("0x") ? "address" : ""}>{children}</strong>
);

export function Review({ proposal: fromLink }: { proposal: Proposal }) {
  // Signatures already stored here for the same hash are added to the ones in the link.
  const [proposal] = useState<Proposal>(() => {
    const known = find(hashTx(fromLink.tx).safeTx);
    return {
      tx: fromLink.tx,
      signatures: [...new Set([...fromLink.signatures, ...(known?.proposal.signatures ?? [])])],
    };
  });
  const [executed, setExecuted] = useState(false);
  const [changed, setChanged] = useState(false);
  const { data, error, loading, reload } = useLoad(() => evaluate(proposal), [proposal]);

  // Keep only proposals an owner really signed, so a random link cannot fill the list.
  useEffect(() => {
    if (data?.kind === "ready" && data.signatures.length > 0) {
      save({ tx: proposal.tx, signatures: data.signatures.map((s) => s.signature) });
    }
  }, [data, proposal]);

  if (loading) return <Loading>Checking this proposal on every node</Loading>;
  if (error || !data) return <NodeProblem error={error} retry={reload} />;
  if (data.kind === "no-safe") {
    return (
      <Notice
        icon="shield"
        title={`No Safe is published for ${CHAINS[proposal.tx.chain].name} yet`}
      >
        Signing is off until the Safe exists and its address and owners are published in this app.
      </Notice>
    );
  }
  if (data.kind === "other-safe") {
    return (
      <Notice icon="info" tone="red" title="This link is for a different Safe">
        Its address is not the DEX223 Safe. Do not sign it, and tell the other owners who sent it.
      </Notice>
    );
  }

  if (data.kind === "safe-problem") {
    return (
      <>
        <a className="back" href="#/">
          <Icon name="back" /> All proposals
        </a>
        <div className="title">
          <h1>The Safe does not pass its checks</h1>
          <p className="muted large">
            Signing is off for every proposal. Right after an owner or the number of signatures
            changes this is expected, until the published list in this app is updated. At any other
            time, sign nothing and tell the other owners.
          </p>
        </div>
        {data.used && (
          <p className="alert warn">
            <Icon name="info" size={18} />
            Number {String(proposal.tx.nonce)} was already used, so this proposal cannot run again.
          </p>
        )}
        <Card title="What is wrong" tone="danger">
          <CheckList checks={data.safe.checks.filter((c) => c.state === "fail")} />
        </Card>
      </>
    );
  }

  const { description, safe, signatures, checks, now } = data;
  const failed = checks.filter((c) => c.state === "fail");
  const passed = checks.filter((c) => c.state === "pass").length;
  const conflict = loadAll().some(
    (s) =>
      s.id !== data.hashes.safeTx &&
      s.proposal.tx.chain === proposal.tx.chain &&
      s.proposal.tx.nonce === proposal.tx.nonce &&
      isAddressEqual(s.proposal.tx.safe, proposal.tx.safe as Address),
  );
  return (
    <>
      <a className="back" href="#/">
        <Icon name="back" /> All proposals
      </a>
      <div className="title">
        <div className="tags">
          <span>Proposal #{String(proposal.tx.nonce)}</span>
          <Badge tone="purple">
            {signatures.length} of {safe.threshold || PINS[proposal.tx.chain]?.threshold} signatures
          </Badge>
          {description ? (
            <ImpactBadge impact={description.impact} />
          ) : (
            <Badge tone="red">Blocked</Badge>
          )}
        </div>
        <h1>{description?.title ?? "This proposal cannot be signed here"}</h1>
      </div>
      <StorageWarning />
      {changed && (
        <p className="alert warn" role="alert">
          <Icon name="warning" size={18} />
          Something changed since you opened this page, so your wallet was not asked. Read it again.
        </p>
      )}
      <div className="columns">
        <div className="stack">
          {failed.length > 0 && (
            <Card title="Why signing is off" tone="danger">
              <CheckList checks={failed} />
            </Card>
          )}
          {conflict && !data.used && (
            <p className="alert warn">
              <Icon name="warning" size={18} />
              This browser holds another proposal with the same number. Only one of them can ever
              run.
            </p>
          )}
          {description && (
            <Card title="What changes">
              <p className="muted large">{description.summary}</p>
              {description.change && !data.used && !executed && (
                <div className="change">
                  <div>
                    <span>Now</span>
                    <Value>{now ?? "Could not be read"}</Value>
                  </div>
                  <Icon name="right" />
                  <div className="after">
                    <span>After</span>
                    <Value>{description.change.after}</Value>
                  </div>
                </div>
              )}
            </Card>
          )}
          <ExactCall ready={data} />
          {description && (
            <Card
              title="Automatic checks"
              aside={
                <Badge tone={failed.length ? "red" : passed === checks.length ? "green" : "grey"}>
                  {passed} of {checks.length} passed
                </Badge>
              }
            >
              <CheckList checks={checks} />
            </Card>
          )}
        </div>
        <aside className="stack">
          {description ? (
            <>
              <Panel
                ready={data}
                reload={reload}
                onChanged={() => {
                  setChanged(true);
                  reload();
                }}
                onExecuted={() => setExecuted(true)}
              />
              {!data.used && !executed && (
                <Card title="Your wallet will show">
                  <HashBox title="Message hash" value={data.hashes.message} />
                  <HashBox title="Domain hash" value={data.hashes.domain} />
                  <HashBox title="Safe transaction hash" value={data.hashes.safeTx} />
                  <p className="muted small-text">
                    Compare these on your hardware wallet before you confirm there.
                  </p>
                </Card>
              )}
              {!executed && <CancelCard ready={data} />}
            </>
          ) : (
            <Card title="Signing is off">
              <p className="muted">
                Do not sign this in another app either. Ask the person who sent it what it is for,
                by voice or video.
              </p>
              <Button disabled>Sign proposal</Button>
            </Card>
          )}
        </aside>
      </div>
    </>
  );
}
