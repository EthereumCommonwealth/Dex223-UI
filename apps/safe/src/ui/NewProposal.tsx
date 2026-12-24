import { type FormEvent, Fragment, useEffect, useMemo, useRef, useState } from "react";

import { CONTRACTS } from "../config/contracts";
import type { ChainId } from "../config/network";
import {
  type Action,
  actionsFor,
  factoriesHeldBy,
  type Field,
  FieldError,
  type Values,
} from "../lib/actions";
import { feeText } from "../lib/describe";
import { pinnedSafe } from "../lib/evaluate";
import { proposalHash } from "../lib/link";
import type { SafeState } from "../lib/safe";
import { loadAll } from "../lib/store";
import {
  Button,
  Card,
  ImpactBadge,
  Loading,
  NodeProblem,
  Notice,
  ownerName,
  useLoad,
} from "./parts";

const FEES = [0, 4, 5, 6, 7, 8, 9, 10];

function Input({
  field,
  value,
  error,
  chain,
  safe,
  onChange,
}: {
  field: Field;
  value: string;
  error?: string;
  chain: ChainId;
  safe: SafeState;
  onChange: (value: string) => void;
}) {
  const options: [string, string][] | null =
    field.type === "fee"
      ? FEES.map((f) => [String(f), feeText(f)])
      : field.type === "yesno"
        ? [
            ["yes", "Yes"],
            ["no", "No"],
          ]
        : field.type === "asset"
          ? [
              ["ETH", "ETH"],
              ...CONTRACTS[chain]
                .filter((c) => c.kind === "token")
                .map((c): [string, string] => [c.address, c.name]),
            ]
          : field.type === "owner"
            ? [
                ["", "Pick an owner"],
                ...safe.owners.map((o): [string, string] => [
                  o,
                  `${ownerName(chain, o) ?? "Owner"} ${o}`,
                ]),
              ]
            : null;
  const help = error ?? field.hint;
  const id = `field-${field.key}`;
  const shared = { id, value, "aria-invalid": Boolean(error), "aria-describedby": `${id}-help` };
  return (
    <div className={`field ${error ? "bad" : ""}`}>
      <label htmlFor={id}>{field.label}</label>
      {options ? (
        <select {...shared} onChange={(e) => onChange(e.target.value)}>
          {options.map(([v, text]) => (
            <option key={v} value={v}>
              {text}
            </option>
          ))}
        </select>
      ) : (
        <input
          {...shared}
          autoComplete="off"
          spellCheck={false}
          inputMode={
            field.type === "number" ? "numeric" : field.type === "amount" ? "decimal" : undefined
          }
          className={field.type === "address" ? "mono" : ""}
          placeholder={field.type === "address" ? "0x…" : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {help && (
        <small id={`${id}-help`} role={error ? "alert" : undefined}>
          {help}
        </small>
      )}
    </div>
  );
}

function Form({ action, chain, safe }: { action: Action; chain: ChainId; safe: SafeState }) {
  // The first number this browser has no proposal for.
  const suggested = useMemo(() => {
    const taken = new Set(
      loadAll()
        .filter((s) => s.proposal.tx.chain === chain && s.proposal.tx.safe === safe.address)
        .map((s) => s.proposal.tx.nonce),
    );
    let n = safe.nonce;
    while (taken.has(n)) n++;
    return n;
  }, [chain, safe]);
  const [values, setValues] = useState<Values>({});
  const [nonce, setNonce] = useState(String(suggested));
  const [error, setError] = useState<{ key: string; text: string } | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    try {
      if (!/^\d{1,15}$/.test(nonce.trim()) || BigInt(nonce.trim()) < safe.nonce) {
        throw new FieldError("nonce", `Enter ${safe.nonce} or a later number.`);
      }
      const tx = action.build(values, safe);
      window.location.hash = proposalHash({
        tx: {
          chain,
          safe: safe.address,
          ...tx,
          operation: 0,
          nonce: BigInt(nonce.trim()),
        },
        signatures: [],
      });
    } catch (e) {
      if (!(e instanceof FieldError)) throw e;
      setError({ key: e.key, text: e.message });
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <Card title="2. Details" aside={<ImpactBadge impact={action.impact} />}>
        <p className="muted">
          {action.group}: {action.title}
        </p>
        {action.fields.map((f) => (
          <Input
            key={f.key}
            field={f}
            chain={chain}
            safe={safe}
            value={values[f.key] ?? ""}
            error={error?.key === f.key ? error.text : undefined}
            onChange={(v) => {
              setValues((old) => ({ ...old, [f.key]: v }));
              setError(null);
            }}
          />
        ))}
        <div className={`field ${error?.key === "nonce" ? "bad" : ""}`}>
          <label htmlFor="field-nonce">Number</label>
          <input
            id="field-nonce"
            inputMode="numeric"
            value={nonce}
            aria-describedby="field-nonce-help"
            onChange={(e) => {
              setNonce(e.target.value);
              setError(null);
            }}
          />
          <small id="field-nonce-help">
            {error?.key === "nonce"
              ? error.text
              : `${suggested} is the next number this browser has no proposal for. Proposals run in order.`}
          </small>
        </div>
        <Button type="submit">Review proposal</Button>
        <p className="muted small-text">
          Nothing is signed or sent yet. All checks run on the next page.
        </p>
      </Card>
    </form>
  );
}

export function NewProposal({ chain }: { chain: ChainId }) {
  const [id, setId] = useState<string | null>(null);
  const details = useRef<HTMLDivElement>(null);
  // On a phone the form sits below the whole list, so bring it into view.
  useEffect(() => {
    if (id) details.current?.scrollIntoView({ block: "nearest" });
  }, [id]);
  const { data, error, loading, reload } = useLoad(async () => {
    const safe = await pinnedSafe(chain);
    return { safe, held: safe?.ok ? await factoriesHeldBy(chain, safe.address) : [] };
  }, [chain]);
  const actions = useMemo(() => actionsFor(chain, data?.held), [chain, data]);
  if (loading) return <Loading>Checking the Safe on every node</Loading>;
  if (error || !data) return <NodeProblem error={error} retry={reload} />;
  const { safe } = data;
  if (safe === null || !safe.ok) {
    return (
      <Notice icon="shield" title="Proposals are off">
        They need a published Safe that passes every check. See the overview.
      </Notice>
    );
  }
  const action = actions.find((a) => a.id === id);
  return (
    <>
      <div className="title">
        <h1>New proposal</h1>
        <p className="muted large">
          Pick what the Safe should do. Only actions this app fully understands are offered.
        </p>
      </div>
      <div className="columns even">
        <Card title="1. Action">
          <div className="actions">
            {actions.map((a, i) => (
              <Fragment key={a.id}>
                {a.group !== actions[i - 1]?.group && <h3>{a.group}</h3>}
                <button
                  type="button"
                  className="action"
                  aria-pressed={a.id === id}
                  onClick={() => setId(a.id)}
                >
                  <span className="grow">
                    <strong>{a.title}</strong>
                    <small>{a.detail}</small>
                  </span>
                  <ImpactBadge impact={a.impact} />
                </button>
              </Fragment>
            ))}
          </div>
        </Card>
        <div className="sticky" ref={details}>
          {action ? (
            <Form key={action.id} action={action} chain={chain} safe={safe} />
          ) : (
            <Card title="2. Details">
              <p className="empty">Pick an action first.</p>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
