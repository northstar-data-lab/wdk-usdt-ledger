export type SupportedChainId =
  | "ethereum"
  | "arbitrum"
  | "polygon"
  | "optimism"
  | "solana";

export type ChainFamily = "evm" | "solana";

export interface TokenSpec {
  symbol: string;
  name: string;
  address: string;
  decimals: number;
  pricingSymbol: string;
}

export interface ChainSpec {
  id: SupportedChainId;
  family: ChainFamily;
  name: string;
  nativeSymbol: string;
  nativeDecimals: number;
  pricingSymbol: string;
  defaultRpcUrl: string;
  explorerTxBaseUrl: string;
  tokens: TokenSpec[];
}

export interface AssetBalance {
  symbol: string;
  name: string;
  contractOrMint: string;
  rawAmount: string;
  decimals: number;
  formattedAmount: number;
  spotUsd: number | null;
  usdValue: number | null;
}

export interface ChainSnapshot {
  chain: SupportedChainId;
  chainName: string;
  family: ChainFamily;
  address: string;
  rpcUrl: string;
  assets: AssetBalance[];
  totalUsd: number;
  queriedAt: string;
  warning?: string;
}

export interface TreasurySnapshot {
  generatedAt: string;
  pricingSource: string;
  spotPricesUsd: Record<string, number>;
  chains: ChainSnapshot[];
  grandTotalUsd: number;
}

export type EntryDirection = "INFLOW" | "OUTFLOW" | "FEE_ONLY" | "QUOTE";

export interface LedgerEntry {
  id: string;
  timestampIso: string;
  chain: SupportedChainId | string;
  address: string;
  direction: EntryDirection;
  assetSymbol: string;
  assetContract: string;
  amount: number;
  usdValue: number | null;
  feeAssetSymbol: string;
  feeAmount: number;
  feeUsd: number | null;
  feeBreakdown?: {
    baseFee?: number;
    priorityFee?: number;
    tokenTransferFee?: number;
    failedTxBurn?: boolean;
  };
  counterparty: string;
  txHash: string;
  explorerUrl: string;
  memo?: string;
  source: "onchain_rpc" | "wdk_middleware";
}

export interface TrialBalance {
  totalInflowCount: number;
  totalOutflowCount: number;
  totalFeeEvents: number;
  byAssetNet: Record<string, number>;
  totalGasFeeUsd: number;
  totalDoubleEntryDebitsUsd: number;
  totalDoubleEntryCreditsUsd: number;
  isBalanced: boolean;
}

export interface ReconcileReport {
  generatedAt: string;
  chain: SupportedChainId | string;
  address: string;
  entries: LedgerEntry[];
  trialBalance: TrialBalance;
  warnings: string[];
}

export type ExportFormat = "xero" | "quickbooks" | "double-entry" | "md" | "json";
