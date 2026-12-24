import {
  type ButtonHTMLAttributes,
  type DependencyList,
  type ReactNode,
  useCallback,
  useEffect,
  useState,
} from "react";
import { type Address, getAddress, isAddressEqual } from "viem";

import { type ChainId, PINS } from "../config/network";
import type { Impact } from "../lib/describe";
import { NodesError } from "../lib/rpc";
import { type Check, ReleaseError } from "../lib/safe";
import { storageWorks } from "../lib/store";
import { Icon, type IconName } from "./icons";

export const groups = (hex: string) =>
  `${hex.slice(0, 2)}${
    hex
      .slice(2)
      .match(/.{1,4}/g)
      ?.join(" ") ?? ""
  }`;
export const groupHash = (hex: string) =>
  hex
    .slice(2)
    .match(/.{1,4}/g)
    ?.join(" ") ?? "";
export const short = (address: Address) => `${address.slice(0, 6)}…${address.slice(-4)}`;

export const ownerName = (chain: ChainId, address: Address) =>
  PINS[chain]?.owners.find((o) => isAddressEqual(o.address, address))?.name;

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  look?: "primary" | "secondary" | "outline" | "danger";
  small?: boolean;
};

export const Button = ({ look = "primary", small, className = "", ...rest }: ButtonProps) => (
  <button
    type="button"
    className={`button ${look} ${small ? "small" : ""} ${className}`}
    {...rest}
  />
);

export const Card = ({
  title,
  aside,
  children,
  tone,
}: {
  title?: string;
  aside?: ReactNode;
  children?: ReactNode;
  tone?: "danger";
}) => (
  <section className={`card ${tone ?? ""}`}>
    {title && (
      <div className="card-head">
        <h2>{title}</h2>
        {aside}
      </div>
    )}
    {children}
  </section>
);

export const Badge = ({
  tone = "grey",
  children,
}: {
  tone?: "grey" | "green" | "purple" | "red";
  children: ReactNode;
}) => <span className={`badge ${tone}`}>{children}</span>;

export const ImpactBadge = ({ impact }: { impact: Impact }) => (
  <Badge tone={impact === "high" ? "red" : "grey"}>
    {{ low: "Low impact", medium: "Medium impact", high: "High impact" }[impact]}
  </Badge>
);

const CHECK_ICON = { pass: "check", warn: "warning", fail: "close" } as const;
const CHECK_WORD = { pass: "Passed", warn: "Warning", fail: "Failed" } as const;

export const CheckList = ({ checks }: { checks: Check[] }) => (
  <ul className="checks">
    {checks.map((c) => (
      <li key={c.title} className={c.state}>
        <span className="dot">
          <Icon name={CHECK_ICON[c.state]} size={14} />
        </span>
        <div>
          <strong>
            <span className="sr">{CHECK_WORD[c.state]}: </span>
            {c.title}
          </strong>
          <p>{c.detail}</p>
        </div>
      </li>
    ))}
  </ul>
);

export const Notice = ({
  icon,
  tone = "grey",
  title,
  children,
  action,
}: {
  icon: IconName;
  tone?: "grey" | "orange" | "red" | "green";
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) => (
  <section className="card notice" role={tone === "red" ? "alert" : "status"}>
    <span className={`tile ${tone}`}>
      <Icon name={icon} size={24} />
    </span>
    <h2>{title}</h2>
    <p>{children}</p>
    {action}
  </section>
);

export const HashBox = ({
  title,
  value,
  main,
}: {
  title: string;
  value: string;
  main?: boolean;
}) => (
  <div className={`hash ${main ? "main" : ""}`}>
    <span>{title}</span>
    <code>{groupHash(value)}</code>
  </div>
);

/** Shows whether the copy worked: a silent failure could leave an old address on the clipboard. */
export const CopyButton = ({
  text,
  children,
  ...rest
}: ButtonProps & { text: string; children: ReactNode }) => {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 2500);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <Button
      {...rest}
      onClick={async () => {
        try {
          // The clipboard is missing altogether in some in-app browsers.
          await navigator.clipboard.writeText(text);
          setState("copied");
        } catch {
          setState("failed");
        }
      }}
    >
      <span aria-live="polite">
        {state === "copied" ? "Copied" : state === "failed" ? "Could not copy" : children}
      </span>
    </Button>
  );
};

export const FullAddress = ({ address }: { address: Address }) => (
  <code className="address">{groups(getAddress(address))}</code>
);

export const Loading = ({ children }: { children: ReactNode }) => (
  <section className="card loading" role="status">
    <span className="spinner" aria-hidden="true" />
    {children}
  </section>
);

export const NodeProblem = ({ error, retry }: { error: unknown; retry: () => void }) => {
  const again = (
    <Button look="secondary" onClick={retry}>
      Check again
    </Button>
  );
  if (error instanceof NodesError && error.reason === "disagree") {
    return (
      <Notice icon="info" tone="red" title="The nodes gave different answers" action={again}>
        One of them may be wrong or out of date. Signing stays off until they agree.
      </Notice>
    );
  }
  if (error instanceof ReleaseError) {
    return (
      <Notice icon="warning" tone="red" title="Not the official Safe contracts" action={again}>
        {error.message} Do not create or use a Safe here, and tell the other owners.
      </Notice>
    );
  }
  return (
    <Notice icon="info" tone="red" title="Could not check the Safe" action={again}>
      {error instanceof NodesError
        ? "Fewer than two nodes answered. Nothing is assumed, so signing is off."
        : "Something went wrong while checking. Nothing is assumed, so signing is off."}
    </Notice>
  );
};

/** Shown wherever saved proposals matter, because a missing one would otherwise look like none. */
export const StorageWarning = () =>
  storageWorks() ? null : (
    <p className="alert warn" role="status">
      <Icon name="warning" size={18} />
      This browser cannot save proposals. Keep the link yourself, and check on Etherscan before
      executing anything twice.
    </p>
  );

export interface Loaded<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  reload: () => void;
}

/** Drops results that arrive after the question changed, and clears old data while asking again. */
export function useLoad<T>(load: () => Promise<T>, deps: DependencyList): Loaded<T> {
  const [round, setRound] = useState(0);
  const [state, setState] = useState<{ data?: T; error?: unknown; loading: boolean }>({
    loading: true,
  });
  useEffect(() => {
    let live = true;
    setState({ loading: true });
    load().then(
      (data) => live && setState({ data, loading: false }),
      (error: unknown) => {
        console.error(error);
        if (live) setState({ error, loading: false });
      },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, round]);
  const reload = useCallback(() => setRound((r) => r + 1), []);
  return { data: state.data, error: state.error, loading: state.loading, reload };
}
