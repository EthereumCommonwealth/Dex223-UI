import { type Address, isAddressEqual, parseAbi } from "viem";

import { type ChainId, PINS } from "./network";

/** Owner functions this app can explain. Anything that is not here cannot be signed. */
export const ABIS = {
  factory: parseAbi([
    "function setOwner(address _owner)",
    "function enableFeeAmount(uint24 fee, int24 tickSpacing)",
  ]),
  collector: parseAbi([
    "function transferOwnership(address newOwner)",
    "function acceptOwnership()",
    "function setRevenue(address _revenue)",
    "function setDefaultFeeProtocol(uint8 feeProtocol0, uint8 feeProtocol1)",
    "function setPoolFeeProtocol(address pool, uint8 feeProtocol0, uint8 feeProtocol1, bool custom)",
    "function execute(address target, uint256 value, bytes data)",
  ]),
  listing: parseAbi([
    "function transferOwnership(address _newOwner)",
    "function updateMe(string _newURL)",
    "function setPaymentPrice(address paymentToken, uint256 price)",
    "function extractTokens(address _token, uint256 _amount)",
  ]),
  oracle: parseAbi([
    "function transferOwnership(address newOwner)",
    "function acceptOwnership()",
    "function setMinLiquidity(address tokenA, address tokenB, uint128 _minLiquidity)",
  ]),
  token: parseAbi(["function transfer(address to, uint256 amount)"]),
} as const;

export type Kind = keyof typeof ABIS;

export interface Known {
  name: string;
  address: Address;
  kind: Kind;
  /** Collector only: the factory it controls. */
  factory?: Address;
  symbol?: string;
  decimals?: number;
}

const token = (symbol: string, decimals: number, address: Address): Known => ({
  name: symbol,
  kind: "token",
  symbol,
  decimals,
  address,
});

export const CONTRACTS: Record<ChainId, readonly Known[]> = {
  1: [
    { name: "Factory v2", kind: "factory", address: "0x899097B427cd04e1BD07FD3445cc90493300C3a5" },
    { name: "Factory v1", kind: "factory", address: "0xeA0A163e0196Bf1500B1B41d3ADdA0476dC137eb" },
    {
      name: "Fee collector",
      kind: "collector",
      address: "0x984e217ddAE675d706509B02EedB2FAF2F6a342E",
      factory: "0xeA0A163e0196Bf1500B1B41d3ADdA0476dC137eb",
    },
    {
      name: "Core listing v2",
      kind: "listing",
      address: "0x63054Fa5899Bce903E676CC478811bF1fed20E5b",
    },
    {
      name: "Free listing v2",
      kind: "listing",
      address: "0xB442f1362163b168cebAd877067D35Eb8d9176d9",
    },
    {
      name: "Core listing v1",
      kind: "listing",
      address: "0x83E1e7f47536515db9Ec4D7C4024e7395CD11A48",
    },
    {
      name: "Free listing v1",
      kind: "listing",
      address: "0xCc46E110426958E83e9298d46a50572691065eC5",
    },
    token("WETH", 18, "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"),
    token("USDC", 6, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"),
    token("USDT", 6, "0xdAC17F958D2ee523a2206206994597C13D831ec7"),
  ],
  11155111: [
    { name: "Factory", kind: "factory", address: "0xbdC7986B4C46F3629948f78a8F9942A88c111A86" },
    {
      name: "Fee collector",
      kind: "collector",
      address: "0x44f9b4Dfa9AAF2F94C373b4B1d8fb356937b5C90",
      factory: "0xbdC7986B4C46F3629948f78a8F9942A88c111A86",
    },
    {
      name: "Core listing",
      kind: "listing",
      address: "0x6BB287ab1a02Aa8Bb43Ed98D3Bb1DE824E062b35",
    },
    {
      name: "Free listing",
      kind: "listing",
      address: "0xD46566B0682dccD55BBfCAF45C848086143F5a14",
    },
    {
      name: "Margin oracle",
      kind: "oracle",
      address: "0x4859265CDBf63767569A76ab3FE22050008e4354",
    },
    token("WETH", 18, "0xb16F35c0Ae2912430DAc15764477E179D9B9EbEa"),
  ],
};

/** Addresses the app can name but never calls. */
const LABELS: Record<ChainId, readonly { name: string; address: Address }[]> = {
  1: [
    { name: "Revenue", address: "0xFDE47dE2fe7c98688373b6D2F3BD628A5Da0Df3D" },
    { name: "DEX223 deployer key", address: "0x9467a00F2DFBF392254133ff36c291c618dF6f54" },
  ],
  11155111: [
    { name: "Revenue", address: "0xC107239bfe75382112034a269386Ef608aA80EC1" },
    { name: "DEX223 deployer key", address: "0x1b305f986F8015DB6B42fFb4D231C77B3d5Af982" },
  ],
};

export const findContract = (chain: ChainId, address: Address): Known | undefined =>
  CONTRACTS[chain].find((c) => isAddressEqual(c.address, address));

export function nameOf(chain: ChainId, address: Address): string | undefined {
  const pin = PINS[chain];
  if (pin && isAddressEqual(pin.address, address)) return "This Safe";
  const owner = pin?.owners.find((o) => isAddressEqual(o.address, address));
  return (
    findContract(chain, address)?.name ??
    LABELS[chain].find((l) => isAddressEqual(l.address, address))?.name ??
    (owner && `Owner: ${owner.name}`)
  );
}
