import { useEffect, useMemo, useState } from "react";
import { type Address, getAddress, type Hex, isAddress, isAddressEqual, zeroAddress } from "viem";

import { CHAINS } from "../config/chains";
import { nameOf } from "../config/contracts";
import { type ChainId, OWNER_NAMES, PINS, THRESHOLD } from "../config/network";
import { getCode, getReceipt } from "../lib/rpc";
import {
  inspectSafe,
  isWalletCode,
  prepareCreation,
  SAFE_1_4_1,
  type SafeState,
} from "../lib/safe";
import { sendTx, switchChain, WalletError } from "../lib/wallet";
import { WalletList } from "./Connect";
import {
  Button,
  Card,
  CheckList,
  CopyButton,
  FullAddress,
  Loading,
  NodeProblem,
  Notice,
  useLoad,
} from "./parts";
import { useWallet } from "./wallet";

/** One message per owner: null when fine, "" when still empty. */
function problems(chain: ChainId, texts: readonly string[]): (string | null)[] {
  return texts.map((raw, i) => {
    const text = raw.trim();
    if (!text) return "";
    if (!isAddress(text)) return "Not a full, correct address. Copy it again.";
    if (isAddressEqual(text, zeroAddress)) return "This is the empty address.";
    const name = nameOf(chain, text);
    if (name) return `This is the ${name}. Use a wallet only this owner controls.`;
    const same = texts.findIndex(
      (t, j) => j < i && isAddress(t.trim()) && isAddressEqual(t.trim() as Address, text),
    );
    return same === -1
      ? null
      : `Same address as ${OWNER_NAMES[same]}. Every owner needs their own.`;
  });
}

const publishText = (chain: ChainId, address: Address, owners: readonly Address[]) =>
  [
    `  ${chain}: {`,
    `    address: "${address}",`,
    `    threshold: ${THRESHOLD},`,
    "    owners: [",
    ...owners.map((o, i) => `      { name: "${OWNER_NAMES[i]}", address: "${o}" },`),
    "    ],",
    "    created: {",
    "      owners: [",
    ...owners.map((o) => `        "${o}",`),
    "      ],",
    `      threshold: ${THRESHOLD},`,
    "    },",
    "  },",
  ].join("\n");

function Created({
  chain,
  safe,
  owners,
}: {
  chain: ChainId;
  safe: SafeState;
  owners: readonly Address[];
}) {
  return (
    <Card title={safe.ok ? "The Safe exists and passes every check" : "Do not use this Safe"}>
      <FullAddress address={safe.address} />
      <CheckList checks={safe.checks} />
      {safe.ok && (
        <>
          <p className="muted">
            Next, publish it in this app: put the text below in apps/safe/src/config/network.ts by
            pull request. Before it is merged, every owner enters the four addresses on this page
            and checks that the Safe address here is the one in the pull request.
          </p>
          <pre>{publishText(chain, safe.address, owners)}</pre>
          <CopyButton text={publishText(chain, safe.address, owners)}>Copy this text</CopyButton>
        </>
      )}
    </Card>
  );
}

function Creation({ chain, owners }: { chain: ChainId; owners: readonly Address[] }) {
  const { connection } = useWallet();
  const [sent, setSent] = useState<Hex | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const plan = useLoad(async () => {
    const codes = await Promise.all(owners.map((o) => getCode(chain, o)));
    const contractAt = codes.findIndex((c) => !isWalletCode(c));
    if (contractAt !== -1) return { contract: OWNER_NAMES[contractAt] ?? "An owner" };
    const creation = await prepareCreation(chain, owners, THRESHOLD);
    const safe = creation.exists
      ? await inspectSafe(chain, creation.address, {
          threshold: THRESHOLD,
          owners: owners.map((address) => ({ address })),
          created: { owners, threshold: THRESHOLD },
        })
      : null;
    return { creation, safe };
  }, [chain, owners]);
  const { reload } = plan;
  const planned = plan.data && "creation" in plan.data ? plan.data.creation?.address : undefined;

  useEffect(() => {
    if (!sent) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      // A sped-up transaction gets a new hash, so the Safe itself is looked for as well.
      const [receipt, code] = await Promise.all([
        getReceipt(chain, sent).catch(() => null),
        planned ? getCode(chain, planned).catch(() => "0x") : "0x",
      ]);
      if (!live) return;
      if (code !== "0x") {
        setSent(null);
        reload();
        return;
      }
      if (!receipt) {
        timer = setTimeout(() => void poll(), 4000);
        return;
      }
      if (BigInt(receipt.status) !== 1n) setError("The transaction failed. Nothing was created.");
      setSent(null);
      reload();
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [chain, sent, planned, reload]);

  if (plan.loading) return <Loading>Checking the owners and the Safe contracts</Loading>;
  if (plan.error || !plan.data) return <NodeProblem error={plan.error} retry={reload} />;
  if ("contract" in plan.data) {
    return (
      <Notice icon="warning" tone="orange" title="An owner is a contract">
        {plan.data.contract}&apos;s address holds contract code. This app needs a wallet with its
        own key.
      </Notice>
    );
  }
  const { creation, safe } = plan.data;
  if (safe) return <Created chain={chain} safe={safe} owners={owners} />;

  const create = async () => {
    if (!connection) return;
    setBusy(true);
    setError(null);
    try {
      setSent(await sendTx(connection, chain, SAFE_1_4_1.proxyFactory, creation.data));
    } catch (e) {
      setError(e instanceof WalletError ? e.message : "The Safe was not created. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Address of the new Safe">
      <FullAddress address={creation.address} />
      <p className="muted">
        The address follows from the four owners. Every owner can enter the same addresses here and
        must get this same result.
      </p>
      {sent ? (
        <>
          <p role="status">
            Waiting for the network. This page updates by itself, also if you speed the transaction
            up in your wallet.
          </p>
          <a
            className="button outline"
            href={`${CHAINS[chain].explorer}/tx/${sent}`}
            target="_blank"
            rel="noreferrer noopener"
          >
            View on Etherscan
          </a>
          <Button
            look="secondary"
            onClick={() => {
              setSent(null);
              reload();
            }}
          >
            I canceled it, start again
          </Button>
        </>
      ) : !connection ? (
        <WalletList />
      ) : connection.chain !== chain ? (
        <Button
          look="secondary"
          onClick={() =>
            void switchChain(connection.wallet, chain).catch((e: unknown) =>
              setError(e instanceof WalletError ? e.message : "The network was not changed."),
            )
          }
        >
          Switch to {CHAINS[chain].name}
        </Button>
      ) : (
        <Button disabled={busy} onClick={() => void create()}>
          {busy ? "Confirm in your wallet" : "Create Safe"}
        </Button>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </Card>
  );
}

export function CreateSafe({ chain }: { chain: ChainId }) {
  const [texts, setTexts] = useState<string[]>(() => OWNER_NAMES.map(() => ""));
  const found = problems(chain, texts);
  const key = found.every((p) => p === null)
    ? texts.map((t) => getAddress(t.trim() as Address)).join()
    : "";
  const owners = useMemo(() => (key ? (key.split(",") as Address[]) : null), [key]);
  if (PINS[chain]) {
    return (
      <Notice
        icon="shield"
        tone="green"
        title="The Safe already exists"
        action={
          <a className="button primary" href="#/">
            See the Safe
          </a>
        }
      >
        {CHAINS[chain].name} has a published protocol Safe.
      </Notice>
    );
  }
  return (
    <>
      <div className="title">
        <h1>Create the protocol Safe on {CHAINS[chain].name}</h1>
        <p className="muted large">
          Four owners, any three can act. It uses the official Safe 1.4.1 contracts with no modules,
          no guard and no setup call.
        </p>
      </div>
      <div className="columns">
        <div className="stack">
          <Card title="Owners">
            {OWNER_NAMES.map((name, i) => {
              const problem = found[i];
              return (
                <div key={name} className={`field ${problem ? "bad" : ""}`}>
                  <label htmlFor={`owner-${i}`}>{name}</label>
                  <input
                    id={`owner-${i}`}
                    className="mono"
                    placeholder="0x…"
                    autoComplete="off"
                    spellCheck={false}
                    value={texts[i]}
                    aria-invalid={Boolean(problem)}
                    onChange={(e) =>
                      setTexts((old) => old.map((t, j) => (j === i ? e.target.value : t)))
                    }
                  />
                  {problem && <small role="alert">{problem}</small>}
                </div>
              );
            })}
          </Card>
          {owners && <Creation key={key} chain={chain} owners={owners} />}
        </div>
        <aside className="stack">
          <Card title="Signatures needed">
            <p className="big">
              {THRESHOLD} of {OWNER_NAMES.length}
            </p>
            <p className="muted">
              One lost key does not lock the Safe. One stolen key cannot use it.
            </p>
          </Card>
          <Card title="After it exists">
            <p className="muted">
              Every owner opens this app, connects and signs a harmless test proposal. Contracts are
              handed over only after all four have signed one.
            </p>
          </Card>
        </aside>
      </div>
    </>
  );
}
