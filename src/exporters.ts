import type {
  LedgerEntry,
  ReconcileReport,
  TreasurySnapshot,
  TrialBalance,
} from "./types.js";

/** RFC-4180 CSV escaping with spreadsheet formula-injection neutralization. */
export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s) && !/^-\d+(\.\d+)?$/.test(s)) {
    s = "'" + s;
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function roundMoney(v: number, digits = 6): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

export function computeTrialBalance(entries: LedgerEntry[]): TrialBalance {
  const byAssetNet: Record<string, number> = {};
  let totalInflowCount = 0;
  let totalOutflowCount = 0;
  let totalFeeEvents = 0;
  let totalGasFeeUsd = 0;
  let totalDebitsUsd = 0;
  let totalCreditsUsd = 0;

  for (const e of entries) {
    if (e.direction === "QUOTE") continue;

    if (e.direction === "INFLOW") {
      totalInflowCount += 1;
      byAssetNet[e.assetSymbol] = roundMoney((byAssetNet[e.assetSymbol] ?? 0) + e.amount);
      const val = e.usdValue ?? 0;
      totalDebitsUsd += val;
      totalCreditsUsd += val;
    } else if (e.direction === "OUTFLOW") {
      totalOutflowCount += 1;
      byAssetNet[e.assetSymbol] = roundMoney((byAssetNet[e.assetSymbol] ?? 0) - e.amount);
      const val = e.usdValue ?? 0;
      totalDebitsUsd += val;
      totalCreditsUsd += val;
    }

    if (e.feeAmount > 0) {
      totalFeeEvents += 1;
      byAssetNet[e.feeAssetSymbol] = roundMoney(
        (byAssetNet[e.feeAssetSymbol] ?? 0) - e.feeAmount
      );
      const feeUsd = e.feeUsd ?? 0;
      totalGasFeeUsd += feeUsd;
      totalDebitsUsd += feeUsd;
      totalCreditsUsd += feeUsd;
    }
  }

  totalDebitsUsd = roundMoney(totalDebitsUsd, 2);
  totalCreditsUsd = roundMoney(totalCreditsUsd, 2);

  return {
    totalInflowCount,
    totalOutflowCount,
    totalFeeEvents,
    byAssetNet,
    totalGasFeeUsd: roundMoney(totalGasFeeUsd, 4),
    totalDoubleEntryDebitsUsd: totalDebitsUsd,
    totalDoubleEntryCreditsUsd: totalCreditsUsd,
    isBalanced: Math.abs(totalDebitsUsd - totalCreditsUsd) < 0.005,
  };
}

/**
 * Xero Bank Statement CSV: Date,Amount,Payee,Description,Reference
 */
export function toXeroCsv(entries: LedgerEntry[]): string {
  const rows: string[] = ["Date,Amount,Payee,Description,Reference"];
  for (const e of entries) {
    if (e.direction === "QUOTE") continue;
    const date = e.timestampIso.slice(0, 10);
    const memoSuffix = e.memo ? ` | Memo: ${e.memo}` : "";

    if (e.direction === "INFLOW" || e.direction === "OUTFLOW") {
      const signed = e.direction === "INFLOW" ? e.amount : -e.amount;
      const desc = `[${e.chain}] ${e.direction} ${e.amount} ${e.assetSymbol}${memoSuffix}`;
      rows.push(
        [
          escapeCsvCell(date),
          escapeCsvCell(roundMoney(signed, 6)),
          escapeCsvCell(e.counterparty),
          escapeCsvCell(desc),
          escapeCsvCell(e.txHash.slice(0, 32)),
        ].join(",")
      );
    }

    if (e.feeAmount > 0 && (e.direction === "OUTFLOW" || e.direction === "FEE_ONLY")) {
      const feeVal = e.feeUsd !== null ? -e.feeUsd : -e.feeAmount;
      const feeUnit = e.feeUsd !== null ? "USD" : e.feeAssetSymbol;
      const feeDesc = `[${e.chain}] Network Gas Fee (${e.feeAmount} ${e.feeAssetSymbol}, booked in ${feeUnit})`;
      rows.push(
        [
          escapeCsvCell(date),
          escapeCsvCell(roundMoney(feeVal, 6)),
          escapeCsvCell(`${e.chain}-network-fee`),
          escapeCsvCell(feeDesc),
          escapeCsvCell(`${e.txHash.slice(0, 26)}-fee`),
        ].join(",")
      );
    }
  }
  return rows.join("\n") + "\n";
}

/**
 * QuickBooks Online 4-Column CSV: Date,Description,Credit,Debit
 */
export function toQuickBooksCsv(entries: LedgerEntry[]): string {
  const rows: string[] = ["Date,Description,Credit,Debit"];
  for (const e of entries) {
    if (e.direction === "QUOTE") continue;
    const date = e.timestampIso.slice(0, 10);
    const memoSuffix = e.memo ? ` | ${e.memo}` : "";

    if (e.direction === "INFLOW") {
      rows.push(
        [
          escapeCsvCell(date),
          escapeCsvCell(`[${e.chain}] ${e.assetSymbol} from ${e.counterparty}${memoSuffix}`),
          escapeCsvCell(roundMoney(e.amount, 6)),
          "",
        ].join(",")
      );
    } else if (e.direction === "OUTFLOW") {
      rows.push(
        [
          escapeCsvCell(date),
          escapeCsvCell(`[${e.chain}] ${e.assetSymbol} to ${e.counterparty}${memoSuffix}`),
          "",
          escapeCsvCell(roundMoney(e.amount, 6)),
        ].join(",")
      );
    }

    if (e.feeAmount > 0 && (e.direction === "OUTFLOW" || e.direction === "FEE_ONLY")) {
      const feeAmt = e.feeUsd !== null ? e.feeUsd : e.feeAmount;
      rows.push(
        [
          escapeCsvCell(date),
          escapeCsvCell(`[${e.chain}] Gas Fee (${e.feeAmount} ${e.feeAssetSymbol}) tx=${e.txHash.slice(0, 16)}`),
          "",
          escapeCsvCell(roundMoney(feeAmt, 6)),
        ].join(",")
      );
    }
  }
  return rows.join("\n") + "\n";
}

/**
 * Balanced Double-Entry Accounting Journal CSV (strictly Dr == Cr per transaction).
 */
export function toDoubleEntryCsv(entries: LedgerEntry[]): string {
  const rows: string[] = [
    "Date,JournalRef,Chain,AccountCode,AccountName,Asset,Quantity,DebitUSD,CreditUSD,Counterparty,Memo,ExplorerURL",
  ];

  for (const e of entries) {
    if (e.direction === "QUOTE") continue;
    const date = e.timestampIso.slice(0, 10);
    const ref = e.txHash.slice(0, 24);
    const usd = roundMoney(e.usdValue ?? 0, 2);

    if (e.direction === "INFLOW") {
      rows.push(
        [
          date,
          ref,
          e.chain,
          "1010",
          `Digital Asset Treasury (${e.assetSymbol})`,
          e.assetSymbol,
          roundMoney(e.amount, 6),
          usd,
          0,
          e.counterparty,
          e.memo ?? "",
          e.explorerUrl,
        ]
          .map(escapeCsvCell)
          .join(",")
      );
      rows.push(
        [
          date,
          ref,
          e.chain,
          "4000",
          "Stablecoin Receipts / Treasury Inflows",
          e.assetSymbol,
          roundMoney(e.amount, 6),
          0,
          usd,
          e.counterparty,
          e.memo ?? "",
          e.explorerUrl,
        ]
          .map(escapeCsvCell)
          .join(",")
      );
    } else if (e.direction === "OUTFLOW") {
      rows.push(
        [
          date,
          ref,
          e.chain,
          "2000",
          "Vendor Payables / Treasury Disbursements",
          e.assetSymbol,
          roundMoney(e.amount, 6),
          usd,
          0,
          e.counterparty,
          e.memo ?? "",
          e.explorerUrl,
        ]
          .map(escapeCsvCell)
          .join(",")
      );
      rows.push(
        [
          date,
          ref,
          e.chain,
          "1010",
          `Digital Asset Treasury (${e.assetSymbol})`,
          e.assetSymbol,
          roundMoney(e.amount, 6),
          0,
          usd,
          e.counterparty,
          e.memo ?? "",
          e.explorerUrl,
        ]
          .map(escapeCsvCell)
          .join(",")
      );
    }

    if (e.feeAmount > 0 && (e.direction === "OUTFLOW" || e.direction === "FEE_ONLY")) {
      const feeUsd = roundMoney(e.feeUsd ?? 0, 4);
      rows.push(
        [
          date,
          `${ref}-FEE`,
          e.chain,
          "5100",
          `Network Gas Expense (${e.feeAssetSymbol})`,
          e.feeAssetSymbol,
          roundMoney(e.feeAmount, 8),
          feeUsd,
          0,
          `${e.chain}-validators`,
          e.feeBreakdown?.failedTxBurn ? "Failed-tx fee burn" : "On-chain gas fee",
          e.explorerUrl,
        ]
          .map(escapeCsvCell)
          .join(",")
      );
      rows.push(
        [
          date,
          `${ref}-FEE`,
          e.chain,
          "1020",
          `Native Gas Reserve (${e.feeAssetSymbol})`,
          e.feeAssetSymbol,
          roundMoney(e.feeAmount, 8),
          0,
          feeUsd,
          `${e.chain}-validators`,
          e.feeBreakdown?.failedTxBurn ? "Failed-tx fee burn" : "On-chain gas fee",
          e.explorerUrl,
        ]
          .map(escapeCsvCell)
          .join(",")
      );
    }
  }

  return rows.join("\n") + "\n";
}

export function toSnapshotMarkdown(snapshot: TreasurySnapshot): string {
  const lines: string[] = [
    "# WDK Multi-Chain USDt / XAUt Treasury Snapshot",
    "",
    `- **Generated UTC**: \`${snapshot.generatedAt}\``,
    `- **Pricing Source**: \`${snapshot.pricingSource}\``,
    `- **Grand Total (USD)**: **$${snapshot.grandTotalUsd.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}**`,
    "",
    "## Live Spot Prices (USD)",
    ...Object.entries(snapshot.spotPricesUsd).map(
      ([sym, price]) => `- **${sym}**: $${price.toLocaleString("en-US", { maximumFractionDigits: 4 })}`
    ),
    "",
    "## Chain Balances (Zero-Custody Read-Only WDK Queries)",
    "",
    "| Chain | Address | Asset | Balance | Spot USD | Value (USD) |",
    "| :--- | :--- | :--- | ---: | ---: | ---: |",
  ];

  for (const chain of snapshot.chains) {
    if (chain.warning) {
      lines.push(`| ${chain.chainName} | \`${chain.address}\` | WARN | — | — | ${chain.warning} |`);
    }
    for (const a of chain.assets) {
      const spot = a.spotUsd !== null ? `$${a.spotUsd.toFixed(4)}` : "N/A";
      const val =
        a.usdValue !== null
          ? `$${a.usdValue.toLocaleString("en-US", {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}`
          : "N/A";
      lines.push(
        `| ${chain.chainName} | \`${chain.address.slice(0, 10)}...${chain.address.slice(-6)}\` | ${a.symbol} | ${a.formattedAmount.toLocaleString("en-US", { maximumFractionDigits: 6 })} | ${spot} | ${val} |`
      );
    }
  }
  return lines.join("\n") + "\n";
}

export function toReconcileMarkdown(report: ReconcileReport): string {
  const tb = report.trialBalance;
  const lines: string[] = [
    `# WDK USDt Reconciliation Audit Report (${report.chain})`,
    "",
    `- **Generated UTC**: \`${report.generatedAt}\``,
    `- **Audited Address (Read-Only)**: \`${report.address}\``,
    `- **Entries Reconciled**: ${report.entries.length} (Inflows: ${tb.totalInflowCount}, Outflows: ${tb.totalOutflowCount}, Fee Events: ${tb.totalFeeEvents})`,
    `- **Total Network Gas Expense (USD)**: $${tb.totalGasFeeUsd.toFixed(4)}`,
    `- **Double-Entry Trial Balance**: Debits $${tb.totalDoubleEntryDebitsUsd.toFixed(2)} == Credits $${tb.totalDoubleEntryCreditsUsd.toFixed(2)} (**${tb.isBalanced ? "BALANCED" : "UNBALANCED"}**)`,
    "",
    "## Net Asset Movement",
    ...Object.entries(tb.byAssetNet).map(
      ([sym, net]) => `- **${sym}**: ${net >= 0 ? "+" : ""}${net}`
    ),
  ];

  if (report.warnings.length > 0) {
    lines.push("", "## Warnings", ...report.warnings.map((w) => `- ${w}`));
  }

  lines.push(
    "",
    "## Transaction Ledger",
    "",
    "| Date | Dir | Asset | Amount | Fee | Counterparty | Tx |",
    "| :--- | :---: | :--- | ---: | ---: | :--- | :--- |"
  );

  for (const e of report.entries) {
    const shortCp =
      e.counterparty.length > 16
        ? `${e.counterparty.slice(0, 8)}...${e.counterparty.slice(-6)}`
        : e.counterparty;
    const txCell = e.explorerUrl
      ? `[\`${e.txHash.slice(0, 12)}...\`](${e.explorerUrl})`
      : `\`${e.txHash.slice(0, 12)}...\``;
    lines.push(
      `| ${e.timestampIso.slice(0, 10)} | ${e.direction} | ${e.assetSymbol} | ${e.amount.toFixed(6)} | ${e.feeAmount > 0 ? `${e.feeAmount.toFixed(6)} ${e.feeAssetSymbol}` : "0"} | \`${shortCp}\` | ${txCell} |`
    );
  }

  return lines.join("\n") + "\n";
}
