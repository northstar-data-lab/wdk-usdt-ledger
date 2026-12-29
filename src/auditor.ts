import { WalletAccountReadOnlyEvm } from "@tetherto/wdk-wallet-evm";
import { WalletAccountReadOnlySolana } from "@tetherto/wdk-wallet-solana";
import { computeTrialBalance } from "./exporters.js";
import { WdkBitfinexPricingProvider, type PricingProvider } from "./pricing.js";
import { formatRawUnits, getChainSpec } from "./registry.js";
import type {
  AssetBalance,
  ChainSnapshot,
  LedgerEntry,
  ReconcileReport,
  SupportedChainId,
  TreasurySnapshot,
} from "./types.js";

const ERC20_TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export interface SnapshotTarget {
  chain: SupportedChainId;
  address: string;
  rpcUrl?: string;
}

export interface ReconcileEvmOptions {
  chain: Exclude<SupportedChainId, "solana">;
  address: string;
  rpcUrl?: string;
  lookbackBlocks?: number;
  maxLogs?: number;
}

export interface ReconcileSolanaOptions {
  address: string;
  rpcUrl?: string;
  limit?: number;
}

function padAddressTopic(address: string): string {
  const clean = address.toLowerCase().replace(/^0x/, "");
  if (clean.length !== 40) {
    throw new Error(`Invalid EVM address: ${address}`);
  }
  return "0x" + clean.padStart(64, "0");
}

function topicToAddress(topic: string): string {
  return "0x" + topic.slice(-40).toLowerCase();
}

async function jsonRpcCall<T>(
  rpcUrl: string,
  method: string,
  params: unknown[]
): Promise<T> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) {
    throw new Error(`RPC HTTP ${res.status} on ${method}`);
  }
  const body = (await res.json()) as { result?: T; error?: { message?: string } };
  if (body.error) {
    throw new Error(`RPC error on ${method}: ${body.error.message ?? JSON.stringify(body.error)}`);
  }
  return body.result as T;
}

/**
 * Zero-custody multi-chain USDt / XAUt treasury auditor powered by Tether WDK's
 * WalletAccountReadOnlyEvm, WalletAccountReadOnlySolana, and BitfinexPricingClient.
 * Never accepts or accesses private keys or seed phrases.
 */
export class WdkTreasuryAuditor {
  private readonly pricing: PricingProvider;

  constructor(pricing?: PricingProvider) {
    this.pricing = pricing ?? new WdkBitfinexPricingProvider();
  }

  async getTreasurySnapshot(targets: SnapshotTarget[]): Promise<TreasurySnapshot> {
    const neededSymbols = new Set<string>();
    for (const t of targets) {
      const spec = getChainSpec(t.chain);
      neededSymbols.add(spec.pricingSymbol);
      for (const tok of spec.tokens) {
        neededSymbols.add(tok.pricingSymbol);
      }
    }

    const spotPricesUsd = await this.pricing.getSpotPricesUsd([...neededSymbols]);
    const chains: ChainSnapshot[] = [];

    for (const target of targets) {
      const spec = getChainSpec(target.chain);
      const rpcUrl = target.rpcUrl ?? spec.defaultRpcUrl;
      const assets: AssetBalance[] = [];
      let warning: string | undefined;

      try {
        if (spec.family === "evm") {
          const account = new WalletAccountReadOnlyEvm(target.address, {
            provider: rpcUrl,
          });
          const nativeRaw = await account.getBalance();
          const nativeFmt = formatRawUnits(nativeRaw, spec.nativeDecimals);
          const nativeSpot = spotPricesUsd[spec.pricingSymbol.toUpperCase()] ?? null;
          assets.push({
            symbol: spec.nativeSymbol,
            name: `${spec.name} Native Gas`,
            contractOrMint: "NATIVE",
            rawAmount: nativeRaw.toString(),
            decimals: spec.nativeDecimals,
            formattedAmount: nativeFmt,
            spotUsd: nativeSpot,
            usdValue: nativeSpot !== null ? nativeFmt * nativeSpot : null,
          });

          for (const tok of spec.tokens) {
            const tokRaw = await account.getTokenBalance(tok.address);
            const tokFmt = formatRawUnits(tokRaw, tok.decimals);
            const tokSpot = spotPricesUsd[tok.pricingSymbol.toUpperCase()] ?? null;
            assets.push({
              symbol: tok.symbol,
              name: tok.name,
              contractOrMint: tok.address,
              rawAmount: tokRaw.toString(),
              decimals: tok.decimals,
              formattedAmount: tokFmt,
              spotUsd: tokSpot,
              usdValue: tokSpot !== null ? tokFmt * tokSpot : null,
            });
          }
        } else {
          const account = new WalletAccountReadOnlySolana(target.address, {
            provider: rpcUrl,
          });
          const nativeRaw = await account.getBalance();
          const nativeFmt = formatRawUnits(nativeRaw, spec.nativeDecimals);
          const nativeSpot = spotPricesUsd[spec.pricingSymbol.toUpperCase()] ?? null;
          assets.push({
            symbol: spec.nativeSymbol,
            name: `${spec.name} Native Gas`,
            contractOrMint: "NATIVE",
            rawAmount: nativeRaw.toString(),
            decimals: spec.nativeDecimals,
            formattedAmount: nativeFmt,
            spotUsd: nativeSpot,
            usdValue: nativeSpot !== null ? nativeFmt * nativeSpot : null,
          });

          for (const tok of spec.tokens) {
            const tokRaw = await account.getTokenBalance(tok.address);
            const tokFmt = formatRawUnits(tokRaw, tok.decimals);
            const tokSpot = spotPricesUsd[tok.pricingSymbol.toUpperCase()] ?? null;
            assets.push({
              symbol: tok.symbol,
              name: tok.name,
              contractOrMint: tok.address,
              rawAmount: tokRaw.toString(),
              decimals: tok.decimals,
              formattedAmount: tokFmt,
              spotUsd: tokSpot,
              usdValue: tokSpot !== null ? tokFmt * tokSpot : null,
            });
          }
        }
      } catch (err) {
        warning = err instanceof Error ? err.message : String(err);
      }

      const totalUsd = assets.reduce((acc, a) => acc + (a.usdValue ?? 0), 0);
      chains.push({
        chain: spec.id,
        chainName: spec.name,
        family: spec.family,
        address: target.address,
        rpcUrl,
        assets,
        totalUsd,
        queriedAt: new Date().toISOString(),
        warning,
      });
    }

    const grandTotalUsd = chains.reduce((acc, c) => acc + c.totalUsd, 0);
    return {
      generatedAt: new Date().toISOString(),
      pricingSource: "@tetherto/wdk-pricing-bitfinex-http",
      spotPricesUsd,
      chains,
      grandTotalUsd,
    };
  }

  /**
   * Reconciles ERC-20 USDt / XAUt inbound & outbound transfers on an EVM chain
   * over a recent block range, enriching outbound transactions with exact gas fees
   * via WDK's WalletAccountReadOnlyEvm.getTransactionReceipt().
   */
  async reconcileEvmTransfers(options: ReconcileEvmOptions): Promise<ReconcileReport> {
    const spec = getChainSpec(options.chain);
    const rpcUrl = options.rpcUrl ?? spec.defaultRpcUrl;
    const lookback = options.lookbackBlocks ?? 500;
    const maxLogs = options.maxLogs ?? 50;
    const warnings: string[] = [];

    const spotPrices = await this.pricing.getSpotPricesUsd([
      spec.pricingSymbol,
      ...spec.tokens.map((t) => t.pricingSymbol),
    ]);

    const latestHex = await jsonRpcCall<string>(rpcUrl, "eth_blockNumber", []);
    const latestBlock = parseInt(latestHex, 16);
    const fromBlock = Math.max(0, latestBlock - lookback);
    const fromHex = "0x" + fromBlock.toString(16);
    const toHex = "0x" + latestBlock.toString(16);
    const addrTopic = padAddressTopic(options.address);

    const wdkAccount = new WalletAccountReadOnlyEvm(options.address, {
      provider: rpcUrl,
    });

    interface RawLog {
      address: string;
      topics: string[];
      data: string;
      blockNumber: string;
      transactionHash: string;
      logIndex: string;
    }

    const blockTsCache = new Map<string, string>();
    const getBlockIso = async (blockHex: string): Promise<string> => {
      const cached = blockTsCache.get(blockHex);
      if (cached) return cached;
      try {
        const blk = await jsonRpcCall<{ timestamp?: string }>(
          rpcUrl,
          "eth_getBlockByNumber",
          [blockHex, false]
        );
        const tsSec = blk?.timestamp ? parseInt(blk.timestamp, 16) : Math.floor(Date.now() / 1000);
        const iso = new Date(tsSec * 1000).toISOString();
        blockTsCache.set(blockHex, iso);
        return iso;
      } catch {
        return new Date().toISOString();
      }
    };

    const entries: LedgerEntry[] = [];

    for (const tok of spec.tokens) {
      let inLogs: RawLog[] = [];
      let outLogs: RawLog[] = [];
      try {
        inLogs = await jsonRpcCall<RawLog[]>(rpcUrl, "eth_getLogs", [
          {
            fromBlock: fromHex,
            toBlock: toHex,
            address: tok.address,
            topics: [ERC20_TRANSFER_TOPIC, null, addrTopic],
          },
        ]);
        outLogs = await jsonRpcCall<RawLog[]>(rpcUrl, "eth_getLogs", [
          {
            fromBlock: fromHex,
            toBlock: toHex,
            address: tok.address,
            topics: [ERC20_TRANSFER_TOPIC, addrTopic, null],
          },
        ]);
      } catch (err) {
        warnings.push(
          `${tok.symbol} log scan (${fromBlock}..${latestBlock}) failed: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
        continue;
      }

      const tagged: Array<{ dir: "INFLOW" | "OUTFLOW"; log: RawLog }> = [
        ...inLogs.map((log) => ({ dir: "INFLOW" as const, log })),
        ...outLogs.map((log) => ({ dir: "OUTFLOW" as const, log })),
      ].slice(0, maxLogs);

      for (const item of tagged) {
        const { dir, log } = item;
        const rawValue = BigInt(log.data === "0x" ? "0x0" : log.data);
        const amount = formatRawUnits(rawValue, tok.decimals);
        const tokSpot = spotPrices[tok.pricingSymbol.toUpperCase()] ?? null;
        const nativeSpot = spotPrices[spec.pricingSymbol.toUpperCase()] ?? null;
        const timestampIso = await getBlockIso(log.blockNumber);
        const counterparty =
          dir === "INFLOW"
            ? topicToAddress(log.topics[1] ?? "0x" + "0".repeat(64))
            : topicToAddress(log.topics[2] ?? "0x" + "0".repeat(64));

        let feeAmount = 0;
        let feeUsd: number | null = null;
        if (dir === "OUTFLOW") {
          try {
            const receipt = (await wdkAccount.getTransactionReceipt(
              log.transactionHash
            )) as { gasUsed?: bigint; gasPrice?: bigint; effectiveGasPrice?: bigint } | null;
            if (receipt?.gasUsed) {
              const gasPrice = receipt.effectiveGasPrice ?? receipt.gasPrice ?? 0n;
              feeAmount = formatRawUnits(receipt.gasUsed * gasPrice, spec.nativeDecimals);
              feeUsd = nativeSpot !== null ? feeAmount * nativeSpot : null;
            }
          } catch {
            // Optional receipt gas enrichment failed on public node
          }
        }

        entries.push({
          id: `${spec.id}:${log.transactionHash}:${log.logIndex}`,
          timestampIso,
          chain: spec.id,
          address: options.address,
          direction: dir,
          assetSymbol: tok.symbol,
          assetContract: tok.address,
          amount,
          usdValue: tokSpot !== null ? amount * tokSpot : null,
          feeAssetSymbol: spec.nativeSymbol,
          feeAmount,
          feeUsd,
          counterparty,
          txHash: log.transactionHash,
          explorerUrl: `${spec.explorerTxBaseUrl}${log.transactionHash}`,
          source: "onchain_rpc",
        });
      }
    }

    entries.sort((a, b) => a.timestampIso.localeCompare(b.timestampIso));
    return {
      generatedAt: new Date().toISOString(),
      chain: spec.id,
      address: options.address,
      entries,
      trialBalance: computeTrialBalance(entries),
      warnings,
    };
  }

  /**
   * Reconciles Solana USDt transfers & SOL network fee breakdown (base fee,
   * priority fee, failed-tx burn, and SPL memo tags) for a public address.
   */
  async reconcileSolanaTransfers(options: ReconcileSolanaOptions): Promise<ReconcileReport> {
    const spec = getChainSpec("solana");
    const rpcUrl = options.rpcUrl ?? spec.defaultRpcUrl;
    const limit = Math.min(options.limit ?? 20, 50);
    const warnings: string[] = [];

    const spotPrices = await this.pricing.getSpotPricesUsd(["SOL", "USDT"]);
    const solSpot = spotPrices.SOL ?? null;

    interface SigInfo {
      signature: string;
      blockTime?: number | null;
      err?: unknown;
      memo?: string | null;
    }

    const sigs = await jsonRpcCall<SigInfo[]>(rpcUrl, "getSignaturesForAddress", [
      options.address,
      { limit },
    ]);

    const usdtMint = spec.tokens[0].address;
    const entries: LedgerEntry[] = [];

    for (const s of sigs) {
      const tsIso = s.blockTime
        ? new Date(s.blockTime * 1000).toISOString()
        : new Date().toISOString();

      try {
        interface SolTx {
          meta?: {
            err?: unknown;
            fee?: number;
            preTokenBalances?: Array<{
              mint: string;
              owner?: string;
              uiTokenAmount?: { uiAmountString?: string };
            }>;
            postTokenBalances?: Array<{
              mint: string;
              owner?: string;
              uiTokenAmount?: { uiAmountString?: string };
            }>;
          };
          transaction?: {
            signatures?: string[];
            message?: { accountKeys?: Array<{ pubkey?: string } | string> };
          };
        }

        const tx = await jsonRpcCall<SolTx | null>(rpcUrl, "getTransaction", [
          s.signature,
          { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 },
        ]);
        if (!tx?.meta) continue;

        const feeLamports = tx.meta.fee ?? 0;
        const sigCount = tx.transaction?.signatures?.length ?? 1;
        const baseLamports = Math.min(feeLamports, sigCount * 5000);
        const priorityLamports = Math.max(0, feeLamports - baseLamports);
        const feeSol = feeLamports / 1e9;
        const baseSol = baseLamports / 1e9;
        const prioritySol = priorityLamports / 1e9;
        const feeUsd = solSpot !== null ? feeSol * solSpot : null;

        const firstKey = tx.transaction?.message?.accountKeys?.[0];
        const feePayer = typeof firstKey === "string" ? firstKey : firstKey?.pubkey ?? "";
        const paidByUs = feePayer === options.address;

        if (tx.meta.err) {
          if (paidByUs && feeSol > 0) {
            entries.push({
              id: `solana:${s.signature}:burn`,
              timestampIso: tsIso,
              chain: "solana",
              address: options.address,
              direction: "FEE_ONLY",
              assetSymbol: "SOL",
              assetContract: "NATIVE",
              amount: 0,
              usdValue: 0,
              feeAssetSymbol: "SOL",
              feeAmount: feeSol,
              feeUsd,
              feeBreakdown: {
                baseFee: baseSol,
                priorityFee: prioritySol,
                failedTxBurn: true,
              },
              counterparty: "solana-validators",
              txHash: s.signature,
              explorerUrl: `${spec.explorerTxBaseUrl}${s.signature}`,
              memo: s.memo ?? "Failed transaction fee burn",
              source: "onchain_rpc",
            });
          }
          continue;
        }

        const sumOwnerMint = (
          list: NonNullable<SolTx["meta"]>["preTokenBalances"]
        ): number => {
          let total = 0;
          for (const b of list ?? []) {
            if (b.mint === usdtMint && b.owner === options.address) {
              total += Number(b.uiTokenAmount?.uiAmountString ?? 0);
            }
          }
          return total;
        };

        const pre = sumOwnerMint(tx.meta.preTokenBalances);
        const post = sumOwnerMint(tx.meta.postTokenBalances);
        const delta = post - pre;

        if (Math.abs(delta) > 1e-9) {
          entries.push({
            id: `solana:${s.signature}:usdt`,
            timestampIso: tsIso,
            chain: "solana",
            address: options.address,
            direction: delta > 0 ? "INFLOW" : "OUTFLOW",
            assetSymbol: "USDt",
            assetContract: usdtMint,
            amount: Math.abs(delta),
            usdValue: Math.abs(delta),
            feeAssetSymbol: "SOL",
            feeAmount: paidByUs ? feeSol : 0,
            feeUsd: paidByUs ? feeUsd : 0,
            feeBreakdown: paidByUs
              ? { baseFee: baseSol, priorityFee: prioritySol, failedTxBurn: false }
              : undefined,
            counterparty: feePayer || "solana-counterparty",
            txHash: s.signature,
            explorerUrl: `${spec.explorerTxBaseUrl}${s.signature}`,
            memo: s.memo ?? undefined,
            source: "onchain_rpc",
          });
        }
      } catch (err) {
        warnings.push(
          `Solana tx ${s.signature.slice(0, 12)} skipped: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }

    entries.sort((a, b) => a.timestampIso.localeCompare(b.timestampIso));
    return {
      generatedAt: new Date().toISOString(),
      chain: "solana",
      address: options.address,
      entries,
      trialBalance: computeTrialBalance(entries),
      warnings,
    };
  }
}
