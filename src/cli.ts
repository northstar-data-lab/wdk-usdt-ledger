#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { WdkTreasuryAuditor, type SnapshotTarget } from "./auditor.js";
import {
  computeTrialBalance,
  toDoubleEntryCsv,
  toQuickBooksCsv,
  toReconcileMarkdown,
  toSnapshotMarkdown,
  toXeroCsv,
} from "./exporters.js";
import { loadJsonlLedger } from "./middleware.js";
import { listSupportedChains } from "./registry.js";
import type { ExportFormat, ReconcileReport, SupportedChainId } from "./types.js";

function parseArgs(argv: string[]): { cmd: string; flags: Record<string, string> } {
  const cmd = argv[0] ?? "help";
  const flags: Record<string, string> = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = "true";
      }
    }
  }
  return { cmd, flags };
}

function printHelp(): void {
  console.log(`wdk-usdt-ledger — Zero-Custody Multi-Chain USDt/XAUt Treasury Auditor (Tether WDK)

Commands:
  chains
    List supported WDK chains, official USDt/XAUt contracts/mints, and default public RPCs.

  snapshot --evm <0xAddr> [--solana <SolAddr>] [--chains ethereum,arbitrum,polygon,optimism,solana] [--format md|json] [--out <file>]
    Query live read-only multi-chain balances via @tetherto/wdk-wallet-evm & @tetherto/wdk-wallet-solana
    with live USD mark-to-market pricing via @tetherto/wdk-pricing-bitfinex-http.

  reconcile --chain <ethereum|arbitrum|polygon|optimism|solana> --address <addr> [--blocks 500] [--limit 20] [--rpc <url>] [--format xero|quickbooks|double-entry|md|json] [--out <file>]
    Reconcile recent on-chain USDt/XAUt transfers and network gas fees into audit-ready books.

  export-jsonl --input <ledger.jsonl> [--format xero|quickbooks|double-entry|md|json] [--out <file>]
    Convert local WDK audit middleware JSONL logs into Xero, QuickBooks, or Double-Entry CSV.
`);
}

function formatReport(report: ReconcileReport, format: ExportFormat): string {
  switch (format) {
    case "xero":
      return toXeroCsv(report.entries);
    case "quickbooks":
      return toQuickBooksCsv(report.entries);
    case "double-entry":
      return toDoubleEntryCsv(report.entries);
    case "json":
      return JSON.stringify(report, null, 2) + "\n";
    case "md":
    default:
      return toReconcileMarkdown(report);
  }
}

function emitOutput(content: string, outPath?: string): void {
  if (outPath) {
    writeFileSync(outPath, content, "utf8");
    console.error(`Wrote ${content.length} bytes to ${outPath}`);
  } else {
    process.stdout.write(content);
  }
}

async function main(): Promise<void> {
  const { cmd, flags } = parseArgs(process.argv.slice(2));

  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    printHelp();
    return;
  }

  if (cmd === "chains") {
    const chains = listSupportedChains();
    if (flags.format === "json") {
      emitOutput(JSON.stringify(chains, null, 2) + "\n", flags.out);
    } else {
      const lines = [
        "| Chain | Family | Native | Tracked Tether Assets |",
        "| :--- | :---: | :---: | :--- |",
        ...chains.map(
          (c) =>
            `| \`${c.id}\` (${c.name}) | ${c.family} | ${c.nativeSymbol} | ${c.tokens
              .map((t) => `${t.symbol} (\`${t.address}\`)`)
              .join("; ")} |`
        ),
      ];
      emitOutput(lines.join("\n") + "\n", flags.out);
    }
    return;
  }

  const auditor = new WdkTreasuryAuditor();

  if (cmd === "snapshot") {
    const evmAddr = flags.evm;
    const solAddr = flags.solana;
    if (!evmAddr && !solAddr) {
      throw new Error("Provide at least one public address via --evm <0x...> and/or --solana <pubkey>.");
    }
    const requestedChains = (
      flags.chains ??
      [evmAddr ? "ethereum,arbitrum" : "", solAddr ? "solana" : ""].filter(Boolean).join(",")
    )
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean) as SupportedChainId[];

    const targets: SnapshotTarget[] = [];
    for (const ch of requestedChains) {
      if (ch === "solana") {
        if (solAddr) targets.push({ chain: "solana", address: solAddr, rpcUrl: flags.rpc });
      } else if (evmAddr) {
        targets.push({ chain: ch, address: evmAddr, rpcUrl: flags.rpc });
      }
    }

    const snap = await auditor.getTreasurySnapshot(targets);
    const out =
      flags.format === "json" ? JSON.stringify(snap, null, 2) + "\n" : toSnapshotMarkdown(snap);
    emitOutput(out, flags.out);
    return;
  }

  if (cmd === "reconcile") {
    const chain = (flags.chain ?? "").toLowerCase() as SupportedChainId;
    const address = flags.address;
    if (!chain || !address) {
      throw new Error("Usage: wdk-usdt-ledger reconcile --chain <chain> --address <public_address>");
    }
    const format = (flags.format ?? "md") as ExportFormat;
    const report =
      chain === "solana"
        ? await auditor.reconcileSolanaTransfers({
            address,
            rpcUrl: flags.rpc,
            limit: flags.limit ? Number(flags.limit) : 20,
          })
        : await auditor.reconcileEvmTransfers({
            chain,
            address,
            rpcUrl: flags.rpc,
            lookbackBlocks: flags.blocks ? Number(flags.blocks) : 500,
          });
    emitOutput(formatReport(report, format), flags.out);
    return;
  }

  if (cmd === "export-jsonl") {
    const input = flags.input;
    if (!input) {
      throw new Error("Usage: wdk-usdt-ledger export-jsonl --input <ledger.jsonl> [--format xero]");
    }
    const entries = loadJsonlLedger(input);
    const format = (flags.format ?? "xero") as ExportFormat;
    const report: ReconcileReport = {
      generatedAt: new Date().toISOString(),
      chain: "multi-chain",
      address: entries[0]?.address ?? "wdk-middleware",
      entries,
      trialBalance: computeTrialBalance(entries),
      warnings: [],
    };
    emitOutput(formatReport(report, format), flags.out);
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run with --help for usage.`);
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
