import { appendFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import type { MiddlewareFunction } from "@tetherto/wdk";
import { CHAIN_REGISTRY, formatRawUnits } from "./registry.js";
import type { LedgerEntry, SupportedChainId } from "./types.js";

export interface WdkAuditMiddlewareOptions {
  /** Optional path to an append-only JSONL ledger file on local disk. */
  ledgerPath?: string;
  /** Whether to also record dry-run quoteTransfer / quoteSendTransaction calls. Default: true. */
  captureQuotes?: boolean;
  /** Optional in-memory sink invoked for every recorded accounting event. */
  onEntry?: (entry: LedgerEntry) => void;
  /** Optional memo / invoice reference resolver. */
  resolveMemo?: (args: unknown[]) => string | undefined;
}

/**
 * Security guardrail: sensitive property names that the audit middleware
 * explicitly refuses to inspect, log, or serialize.
 */
const FORBIDDEN_SENSITIVE_KEYS = new Set([
  "seed",
  "seedPhrase",
  "mnemonic",
  "privateKey",
  "secretKey",
  "keyPair",
  "_signer",
  "signer",
]);

function safeBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  return 0n;
}

function resolveTokenMeta(chain: string, tokenAddress?: string) {
  const spec = CHAIN_REGISTRY[chain.toLowerCase() as SupportedChainId];
  if (!spec) {
    return {
      symbol: tokenAddress ? "TOKEN" : "NATIVE",
      decimals: tokenAddress ? 6 : 18,
      feeSymbol: "NATIVE",
      feeDecimals: 18,
      explorerTxBaseUrl: "",
    };
  }
  if (!tokenAddress) {
    return {
      symbol: spec.nativeSymbol,
      decimals: spec.nativeDecimals,
      feeSymbol: spec.nativeSymbol,
      feeDecimals: spec.nativeDecimals,
      explorerTxBaseUrl: spec.explorerTxBaseUrl,
    };
  }
  const match = spec.tokens.find(
    (t) => t.address.toLowerCase() === tokenAddress.toLowerCase()
  );
  return {
    symbol: match?.symbol ?? "TOKEN",
    decimals: match?.decimals ?? 6,
    feeSymbol: spec.nativeSymbol,
    feeDecimals: spec.nativeDecimals,
    explorerTxBaseUrl: spec.explorerTxBaseUrl,
  };
}

function persistEntry(entry: LedgerEntry, options: WdkAuditMiddlewareOptions): void {
  if (options.ledgerPath) {
    mkdirSync(dirname(options.ledgerPath), { recursive: true });
    appendFileSync(options.ledgerPath, JSON.stringify(entry) + "\n", "utf8");
  }
  if (options.onEntry) {
    options.onEntry(entry);
  }
}

/**
 * Native @tetherto/wdk account middleware (`wdk.registerMiddleware(chain, createWdkLedgerMiddleware(...))`).
 *
 * Wraps transfer, sendTransaction, quoteTransfer, and quoteSendTransaction to emit
 * immutable double-entry-ready JSONL accounting records without ever reading, copying,
 * or logging private keys or seed phrases.
 */
export function createWdkLedgerMiddleware(
  options: WdkAuditMiddlewareOptions = {}
): MiddlewareFunction {
  const captureQuotes = options.captureQuotes ?? true;

  return async (account, ctx) => {
    const chain = ctx.blockchain;
    const address =
      typeof (account as { getAddress?: () => Promise<string> }).getAddress === "function"
        ? await (account as { getAddress: () => Promise<string> }).getAddress()
        : "unknown";

    const interceptedMethods = new Set([
      "transfer",
      "sendTransaction",
      ...(captureQuotes ? ["quoteTransfer", "quoteSendTransaction"] : []),
    ]);

    return new Proxy(account as Record<string, unknown>, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && FORBIDDEN_SENSITIVE_KEYS.has(prop)) {
          return Reflect.get(target, prop, receiver);
        }
        const orig = Reflect.get(target, prop, receiver);
        if (typeof prop !== "string" || typeof orig !== "function" || !interceptedMethods.has(prop)) {
          return orig;
        }

        return async (...args: unknown[]) => {
          const result = (await orig.apply(target, args)) as Record<string, unknown> | undefined;
          const payload = (args[0] ?? {}) as Record<string, unknown>;
          const secondArg = (args[1] ?? {}) as Record<string, unknown>;

          const isTokenOp = prop === "transfer" || prop === "quoteTransfer";
          const isQuote = prop === "quoteTransfer" || prop === "quoteSendTransaction";

          const tokenContract = isTokenOp ? String(payload.token ?? "") : "NATIVE";
          const meta = resolveTokenMeta(chain, isTokenOp ? tokenContract : undefined);
          const rawAmount = safeBigInt(isTokenOp ? payload.amount : payload.value);
          const rawFee = safeBigInt(result?.fee);
          const rawTokenFee = safeBigInt(result?.transferFee);
          const txHash = isQuote
            ? `quote-${Date.now()}`
            : String(result?.hash ?? result?.signature ?? `tx-${Date.now()}`);

          const amount = formatRawUnits(rawAmount, meta.decimals);
          const feeAmount = formatRawUnits(rawFee, meta.feeDecimals);
          const tokenFeeAmount = formatRawUnits(rawTokenFee, meta.decimals);

          const memo =
            options.resolveMemo?.(args) ??
            (typeof secondArg.memo === "string" ? secondArg.memo : undefined) ??
            (typeof payload.memo === "string" ? payload.memo : undefined);

          const entry: LedgerEntry = {
            id: `${chain}:${txHash}:${prop}`,
            timestampIso: new Date().toISOString(),
            chain,
            address,
            direction: isQuote ? "QUOTE" : "OUTFLOW",
            assetSymbol: meta.symbol,
            assetContract: tokenContract,
            amount,
            usdValue: meta.symbol.toUpperCase().startsWith("USDT") ? amount : null,
            feeAssetSymbol: meta.feeSymbol,
            feeAmount,
            feeUsd: null,
            feeBreakdown:
              tokenFeeAmount > 0 ? { tokenTransferFee: tokenFeeAmount } : undefined,
            counterparty: String(payload.recipient ?? payload.to ?? "unknown"),
            txHash,
            explorerUrl:
              !isQuote && meta.explorerTxBaseUrl ? `${meta.explorerTxBaseUrl}${txHash}` : "",
            memo,
            source: "wdk_middleware",
          };

          persistEntry(entry, options);
          return result;
        };
      },
    }) as typeof account;
  };
}

export function loadJsonlLedger(ledgerPath: string): LedgerEntry[] {
  if (!existsSync(ledgerPath)) return [];
  const raw = readFileSync(ledgerPath, "utf8");
  const entries: LedgerEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    entries.push(JSON.parse(trimmed) as LedgerEntry);
  }
  return entries;
}
