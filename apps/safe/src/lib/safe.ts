import {
  type Address,
  concat,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  getAddress,
  getContractAddress,
  hashDomain,
  hashStruct,
  type Hex,
  isAddressEqual,
  keccak256,
  pad,
  parseAbi,
  recoverAddress,
  size,
  slice,
  zeroAddress,
} from "viem";

import type { ChainId, Pin } from "../config/network";
import { call, getBalance, getCode, getSlot, read } from "./rpc";

export const SAFE_ABI = parseAbi([
  "function nonce() view returns (uint256)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)",
  "function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes32)",
  "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)",
  "function setup(address[] _owners, uint256 _threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)",
  "function swapOwner(address prevOwner, address oldOwner, address newOwner)",
  "function changeThreshold(uint256 _threshold)",
]);

const PROXY_FACTORY_ABI = parseAbi([
  "function proxyCreationCode() pure returns (bytes)",
  "function createProxyWithNonce(address _singleton, bytes initializer, uint256 saltNonce) returns (address)",
]);

/** Safe 1.4.1, the same addresses and code on every network. Code is compared by hash. */
export const SAFE_1_4_1 = {
  proxyFactory: "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67",
  proxyFactoryCode: "0x50c3cdc4074750a7a974204a716c999edd37482f907608d960b2b025ee0b3317",
  fallbackHandler: "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99",
  fallbackHandlerCode: "0x7c6007a5d711cea8dfd5d91f5940ec29c7f200fe511eb1fc1397b367af3c42f9",
  proxyCreationCode: "0x1856e0ee08399d74e0ea0b03adca210aeade6f748969ac023cdcb4dd62dcaf5f",
  singletons: {
    "0x29fcb43b46531bca003ddc8fcb67ffe91900c762":
      "0xb1f926978a0f44a2c0ec8fe822418ae969bd8c3f18d61e5103100339894f81ff",
    "0x41675c099f32341bf84bfc5382af534df5c7461a":
      "0x1fe2df852ba3299d6534ef416eefa406e56ced995bca886ab7a553e6d0c5e1c4",
  } as Record<string, Hex>,
} as const;

/** SafeL2: the same contract, and it also logs every transaction in full. */
export const SINGLETON: Address = "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762";

/** Runtime code inside the published proxy creation code: 0xab bytes after the 0x119-byte constructor. */
const PROXY_RUNTIME: Hex =
  "0x608060405273ffffffffffffffffffffffffffffffffffffffff600054167fa619486e0000000000000000000000000000000000000000000000000000000060003514156050578060005260206000f35b3660008037600080366000845af43d6000803e60008114156070573d6000fd5b3d6000f3fea264697066735822122003d1488ee65e08fa41e58e888a9865554c535f2c77126a82cb4c0f917f31441364736f6c63430007060033";

const SENTINEL: Address = "0x0000000000000000000000000000000000000001";
const GUARD_SLOT: Hex = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
const HANDLER_SLOT: Hex = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5";

/** keccak256("ExecutionSuccess(bytes32,uint256)") */
export const EXECUTION_SUCCESS: Hex =
  "0x442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e";

/** Fixed, so every owner can work out the same address from the same four owners. */
export const SALT_NONCE = 223n;

export interface SafeTx {
  chain: ChainId;
  safe: Address;
  to: Address;
  value: bigint;
  data: Hex;
  operation: 0 | 1;
  nonce: bigint;
}

export interface Check {
  state: "pass" | "warn" | "fail";
  title: string;
  detail: string;
}

export interface SafeState {
  address: Address;
  owners: Address[];
  threshold: number;
  nonce: bigint;
  balance: bigint;
  checks: Check[];
  ok: boolean;
}

export const SAFE_TX_TYPES = {
  SafeTx: [
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "data", type: "bytes" },
    { name: "operation", type: "uint8" },
    { name: "safeTxGas", type: "uint256" },
    { name: "baseGas", type: "uint256" },
    { name: "gasPrice", type: "uint256" },
    { name: "gasToken", type: "address" },
    { name: "refundReceiver", type: "address" },
    { name: "nonce", type: "uint256" },
  ],
} as const;

const DOMAIN_TYPES = {
  EIP712Domain: [
    { name: "chainId", type: "uint256" },
    { name: "verifyingContract", type: "address" },
  ],
};

/** Refund fields are always zero. A link has no way to set them. */
const message = (tx: SafeTx) => ({
  to: tx.to,
  value: tx.value,
  data: tx.data,
  operation: tx.operation,
  safeTxGas: 0n,
  baseGas: 0n,
  gasPrice: 0n,
  gasToken: zeroAddress,
  refundReceiver: zeroAddress,
  nonce: tx.nonce,
});

export interface Hashes {
  domain: Hex;
  message: Hex;
  safeTx: Hex;
}

export function hashTx(tx: SafeTx): Hashes {
  const domain = hashDomain({
    domain: { chainId: tx.chain, verifyingContract: tx.safe },
    types: DOMAIN_TYPES,
  });
  const struct = hashStruct({ data: message(tx), primaryType: "SafeTx", types: SAFE_TX_TYPES });
  return { domain, message: struct, safeTx: keccak256(concat(["0x1901", domain, struct])) };
}

/** The JSON a wallet signs with eth_signTypedData_v4. Numbers are strings so none lose precision. */
export const typedData = (tx: SafeTx) =>
  JSON.stringify(
    {
      types: { ...DOMAIN_TYPES, ...SAFE_TX_TYPES },
      primaryType: "SafeTx",
      domain: { chainId: tx.chain, verifyingContract: tx.safe },
      message: message(tx),
    },
    (_, v) => (typeof v === "bigint" ? v.toString() : v),
  );

/** The hash the Safe contract itself calculates. Must equal hashTx().safeTx. */
export const hashOnChain = (tx: SafeTx) =>
  read(tx.chain, tx.safe, SAFE_ABI, "getTransactionHash", [
    tx.to,
    tx.value,
    tx.data,
    tx.operation,
    0n,
    0n,
    0n,
    zeroAddress,
    zeroAddress,
    tx.nonce,
  ]);

export interface OwnerSignature {
  owner: Address;
  signature: Hex;
}

/** 65 bytes with v 27 or 28 and low s, or null. */
export function normalizeSignature(signature: string): Hex | null {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return null;
  const hex = signature.toLowerCase() as Hex;
  const v = parseInt(hex.slice(130), 16);
  const fixed = v === 0 || v === 1 ? v + 27 : v;
  if (fixed !== 27 && fixed !== 28) return null;
  const s = BigInt(slice(hex, 32, 64));
  if (s > 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n) return null;
  return `${hex.slice(0, 130)}${fixed.toString(16)}` as Hex;
}

/** Keeps one signature per current owner, sorted the way the Safe requires, and counts the rest. */
export async function verifySignatures(
  safeTxHash: Hex,
  owners: readonly Address[],
  signatures: readonly string[],
): Promise<{ valid: OwnerSignature[]; dropped: number }> {
  const valid = new Map<string, OwnerSignature>();
  let dropped = 0;
  for (const raw of new Set(signatures.map((s) => s.toLowerCase()))) {
    const signature = normalizeSignature(raw);
    const signer = signature
      ? await recoverAddress({ hash: safeTxHash, signature }).catch(() => null)
      : null;
    const owner = signer && owners.find((o) => isAddressEqual(o, signer));
    if (!signature || !owner) dropped++;
    else if (!valid.has(owner)) valid.set(owner, { owner, signature });
  }
  const sorted = [...valid.values()].sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1));
  return { valid: sorted, dropped };
}

export function encodeExecution(
  tx: SafeTx,
  signatures: readonly OwnerSignature[],
  threshold: number,
): Hex {
  if (signatures.length < threshold) throw new Error("Not enough signatures");
  return encodeFunctionData({
    abi: SAFE_ABI,
    functionName: "execTransaction",
    args: [
      tx.to,
      tx.value,
      tx.data,
      tx.operation,
      0n,
      0n,
      0n,
      zeroAddress,
      zeroAddress,
      concat(signatures.slice(0, threshold).map((s) => s.signature)),
    ],
  });
}

/** Runs the complete execution, signatures included, without sending it. Throws if it would fail. */
export async function dryRunExecution(tx: SafeTx, from: Address, data: Hex) {
  const result = await call(tx.chain, { from, to: tx.safe, data });
  if (BigInt(result) !== 1n) throw new Error("The Safe reported a failure.");
}

const wordToAddress = (word: Hex) => getAddress(slice(pad(word, { size: 32 }), 12, 32));

const sameSet = (a: readonly Address[], b: readonly Address[]) =>
  a.length === b.length && a.every((x) => b.some((y) => isAddressEqual(x, y)));

/**
 * Reads the Safe from the chain and compares every part that could give someone else control.
 *
 * The owner and module lists are not enough: contract code run during setup can enable a module or
 * an owner that those lists leave out. The address is derived from the setup call, so a Safe at the
 * address this app calculates cannot have run any.
 */
export async function inspectSafe(
  chain: ChainId,
  address: Address,
  expected: Pick<Pin, "threshold" | "created"> & { owners: readonly { address: Address }[] },
): Promise<SafeState> {
  const [proxyCode, singletonWord, handlerWord, guardWord] = await Promise.all([
    getCode(chain, address),
    getSlot(chain, address, pad("0x0", { size: 32 })),
    getSlot(chain, address, HANDLER_SLOT),
    getSlot(chain, address, GUARD_SLOT),
  ]);
  const singleton = wordToAddress(singletonWord);
  const singletonHash = SAFE_1_4_1.singletons[singleton.toLowerCase()];
  const official = proxyCode.toLowerCase() === PROXY_RUNTIME && singletonHash !== undefined;
  // Never call a contract whose code is not the Safe's: its answers mean nothing.
  if (!official) {
    return {
      address,
      owners: [],
      threshold: 0,
      nonce: 0n,
      balance: 0n,
      ok: false,
      checks: [
        {
          state: "fail",
          title: "Not the official Safe code",
          detail: "The code at this address is not the published Safe 1.4.1 release.",
        },
      ],
    };
  }
  const handler = wordToAddress(handlerWord);
  const [singletonCode, handlerCode, owners, threshold, nonce, modules, balance, origin] =
    await Promise.all([
      getCode(chain, singleton),
      getCode(chain, SAFE_1_4_1.fallbackHandler),
      read(chain, address, SAFE_ABI, "getOwners"),
      read(chain, address, SAFE_ABI, "getThreshold"),
      read(chain, address, SAFE_ABI, "nonce"),
      read(chain, address, SAFE_ABI, "getModulesPaginated", [SENTINEL, 10n]),
      getBalance(chain, address),
      prepareCreation(chain, expected.created.owners, expected.created.threshold),
    ]);
  const codeOk =
    keccak256(singletonCode) === singletonHash &&
    keccak256(handlerCode) === SAFE_1_4_1.fallbackHandlerCode;
  const ownersOk = sameSet(
    owners,
    expected.owners.map((o) => o.address),
  );
  const thresholdOk = threshold === BigInt(expected.threshold);
  const extrasOk = modules[0].length === 0 && BigInt(guardWord) === 0n;
  const handlerOk = isAddressEqual(handler, SAFE_1_4_1.fallbackHandler);
  const check = (ok: boolean, title: string, detail: string, badTitle: string, bad: string) =>
    ({
      state: ok ? "pass" : "fail",
      title: ok ? title : badTitle,
      detail: ok ? detail : bad,
    }) satisfies Check;
  const checks: Check[] = [
    check(
      codeOk,
      "Official Safe code",
      "Proxy and Safe 1.4.1 code match the published release, byte for byte.",
      "Not the official Safe code",
      "The code behind this Safe is not the published Safe 1.4.1 release.",
    ),
    check(
      isAddressEqual(origin.address, address),
      "Created without extra setup code",
      "Its address follows from the original owners alone, so no module or owner can be hidden.",
      "Not created the expected way",
      "Its address does not follow from the original owners. Its setup could hide a module or an owner.",
    ),
    check(
      ownersOk && thresholdOk,
      `${owners.length} expected owners, ${threshold} signatures`,
      "Owners on chain are exactly the expected ones.",
      "Owners do not match",
      "Owners or signatures needed on chain differ from the expected ones.",
    ),
    check(
      extrasOk,
      "No modules and no guard",
      "Nothing can move funds without signatures, and nothing can block the owners.",
      "A module or guard is installed",
      "Another contract can act for this Safe or block its owners.",
    ),
    check(
      handlerOk,
      "Standard fallback handler",
      "Extra calls go to the official Safe handler.",
      "Unknown fallback handler",
      "Extra calls to this Safe are answered by a contract this app does not know.",
    ),
  ];
  return {
    address: getAddress(address),
    owners: owners.map((o) => getAddress(o)),
    threshold: Number(threshold),
    nonce,
    balance,
    checks,
    ok: checks.every((c) => c.state !== "fail"),
  };
}

/** True for a plain wallet, including one that uses EIP-7702 delegation: its key still signs. */
export const isWalletCode = (code: Hex) => code === "0x" || /^0xef0100[0-9a-f]{40}$/i.test(code);

/** A security stop, not a glitch: the official contracts are not what they should be. */
export class ReleaseError extends Error {
  constructor() {
    super("The Safe contracts on this network are not the published release.");
    this.name = "ReleaseError";
  }
}

export interface Creation {
  address: Address;
  data: Hex;
  exists: boolean;
}

/** The exact transaction that creates the Safe, and the address it will have. */
export async function prepareCreation(
  chain: ChainId,
  owners: readonly Address[],
  threshold: number,
): Promise<Creation> {
  const [factoryCode, singletonCode, handlerCode, creationCode] = await Promise.all([
    getCode(chain, SAFE_1_4_1.proxyFactory),
    getCode(chain, SINGLETON),
    getCode(chain, SAFE_1_4_1.fallbackHandler),
    read(chain, SAFE_1_4_1.proxyFactory, PROXY_FACTORY_ABI, "proxyCreationCode"),
  ]);
  if (
    keccak256(factoryCode) !== SAFE_1_4_1.proxyFactoryCode ||
    keccak256(singletonCode) !== SAFE_1_4_1.singletons[SINGLETON.toLowerCase()] ||
    keccak256(handlerCode) !== SAFE_1_4_1.fallbackHandlerCode ||
    keccak256(creationCode) !== SAFE_1_4_1.proxyCreationCode
  ) {
    throw new ReleaseError();
  }
  const initializer = encodeFunctionData({
    abi: SAFE_ABI,
    functionName: "setup",
    args: [
      [...owners],
      BigInt(threshold),
      zeroAddress,
      "0x",
      SAFE_1_4_1.fallbackHandler,
      zeroAddress,
      0n,
      zeroAddress,
    ],
  });
  const address = getContractAddress({
    opcode: "CREATE2",
    from: SAFE_1_4_1.proxyFactory,
    salt: keccak256(encodePacked(["bytes32", "uint256"], [keccak256(initializer), SALT_NONCE])),
    bytecode: concat([creationCode, encodeAbiParameters([{ type: "address" }], [SINGLETON])]),
  });
  const data = encodeFunctionData({
    abi: PROXY_FACTORY_ABI,
    functionName: "createProxyWithNonce",
    args: [SINGLETON, initializer, SALT_NONCE],
  });
  return { address, data, exists: size(await getCode(chain, address)) > 0 };
}
