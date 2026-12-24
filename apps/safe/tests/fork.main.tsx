// Entry of the test build: the real app plus a stand-in wallet that uses the throwaway test keys.
import { type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { NODES, OWNER_NAMES, testKey } from "./network.fork";

const rpc = async (method: string, params: unknown) => {
  const response = await fetch(NODES[11155111][0]!, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await response.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
};

[...OWNER_NAMES, "Stranger"].forEach((name, i) => {
  const account = privateKeyToAccount(testKey(i + 1));
  const provider = {
    async request({ method, params }: { method: string; params?: unknown[] }) {
      switch (method) {
        case "eth_accounts":
        case "eth_requestAccounts":
          return [account.address];
        case "eth_signTypedData_v4": {
          await new Promise((r) => setTimeout(r, 1500));
          return account.signTypedData(JSON.parse(params?.[1] as string));
        }
        case "eth_sendTransaction":
          await rpc("anvil_impersonateAccount", [account.address]);
          await rpc("anvil_setBalance", [account.address, "0x56bc75e2d63100000" as Hex]);
          return rpc(method, params);
        default:
          return rpc(method, params ?? []);
      }
    },
  };
  const detail = Object.freeze({ info: { uuid: name, name: `Test ${name}`, icon: "" }, provider });
  window.addEventListener("eip6963:requestProvider", () =>
    window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail })),
  );
});

void import("../src/main");
