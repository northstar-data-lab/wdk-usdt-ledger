import type { ChainSpec, SupportedChainId } from "./types.js";

/**
 * Official Tether USDt / USDt0 / XAUt contract & mint registry across
 * WDK-supported EVM and Solana chains. All default RPC endpoints are public,
 * zero-API-key nodes and can be overridden via CLI flags or environment variables.
 */
export const CHAIN_REGISTRY: Record<SupportedChainId, ChainSpec> = {
  ethereum: {
    id: "ethereum",
    family: "evm",
    name: "Ethereum Mainnet",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    pricingSymbol: "ETH",
    defaultRpcUrl: process.env.WDK_ETH_RPC_URL ?? "https://ethereum-rpc.publicnode.com",
    explorerTxBaseUrl: "https://etherscan.io/tx/",
    tokens: [
      {
        symbol: "USDt",
        name: "Tether USD (Ethereum ERC-20)",
        address: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
        decimals: 6,
        pricingSymbol: "USDt",
      },
      {
        symbol: "XAUt",
        name: "Tether Gold (Ethereum ERC-20)",
        address: "0x68749665FF8D2d112Fa859AA293F07A622782F38",
        decimals: 6,
        pricingSymbol: "XAUT",
      },
    ],
  },
  arbitrum: {
    id: "arbitrum",
    family: "evm",
    name: "Arbitrum One",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    pricingSymbol: "ETH",
    defaultRpcUrl: process.env.WDK_ARB_RPC_URL ?? "https://arbitrum-one-rpc.publicnode.com",
    explorerTxBaseUrl: "https://arbiscan.io/tx/",
    tokens: [
      {
        symbol: "USDt",
        name: "Tether USDt0 (Arbitrum)",
        address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",
        decimals: 6,
        pricingSymbol: "USDt",
      },
    ],
  },
  polygon: {
    id: "polygon",
    family: "evm",
    name: "Polygon PoS",
    nativeSymbol: "POL",
    nativeDecimals: 18,
    pricingSymbol: "POL",
    defaultRpcUrl: process.env.WDK_POLYGON_RPC_URL ?? "https://polygon-bor-rpc.publicnode.com",
    explorerTxBaseUrl: "https://polygonscan.com/tx/",
    tokens: [
      {
        symbol: "USDt",
        name: "Tether USDt0 (Polygon)",
        address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F",
        decimals: 6,
        pricingSymbol: "USDt",
      },
    ],
  },
  optimism: {
    id: "optimism",
    family: "evm",
    name: "OP Mainnet",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    pricingSymbol: "ETH",
    defaultRpcUrl: process.env.WDK_OP_RPC_URL ?? "https://optimism-rpc.publicnode.com",
    explorerTxBaseUrl: "https://optimistic.etherscan.io/tx/",
    tokens: [
      {
        symbol: "USDt",
        name: "Tether USDt0 (Optimism)",
        address: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58",
        decimals: 6,
        pricingSymbol: "USDt",
      },
    ],
  },
  solana: {
    id: "solana",
    family: "solana",
    name: "Solana Mainnet",
    nativeSymbol: "SOL",
    nativeDecimals: 9,
    pricingSymbol: "SOL",
    defaultRpcUrl: process.env.WDK_SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com",
    explorerTxBaseUrl: "https://solscan.io/tx/",
    tokens: [
      {
        symbol: "USDt",
        name: "Tether USD (Solana SPL)",
        address: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
        decimals: 6,
        pricingSymbol: "USDt",
      },
    ],
  },
};

export function getChainSpec(chain: string): ChainSpec {
  const key = chain.toLowerCase() as SupportedChainId;
  const spec = CHAIN_REGISTRY[key];
  if (!spec) {
    throw new Error(
      `Unsupported chain "${chain}". Supported chains: ${Object.keys(CHAIN_REGISTRY).join(", ")}`
    );
  }
  return spec;
}

export function listSupportedChains(): ChainSpec[] {
  return Object.values(CHAIN_REGISTRY);
}

export function formatRawUnits(raw: bigint, decimals: number): number {
  if (raw === 0n) return 0;
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = abs % base;
  const fracStr = frac.toString().padStart(decimals, "0").slice(0, 8);
  const parsed = Number(`${whole.toString()}.${fracStr}`);
  return negative ? -parsed : parsed;
}
