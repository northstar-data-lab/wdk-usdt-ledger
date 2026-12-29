import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CHAIN_REGISTRY,
  formatRawUnits,
  createWdkLedgerMiddleware,
  loadJsonlLedger,
  computeTrialBalance,
  toXeroCsv,
  toQuickBooksCsv,
  toDoubleEntryCsv,
  escapeCsvCell,
  StaticPricingProvider,
} from "../src/index.js";
import { handleMcpRequest } from "../src/mcp.js";
import type { LedgerEntry } from "../src/types.js";

test("CHAIN_REGISTRY exposes official Ethereum USDt/XAUt and Solana USDt specs", () => {
  assert.equal(CHAIN_REGISTRY.ethereum.tokens[0].address, "0xdAC17F958D2ee523a2206206994597C13D831ec7");
  assert.equal(CHAIN_REGISTRY.ethereum.tokens[1].symbol, "XAUt");
  assert.equal(CHAIN_REGISTRY.solana.tokens[0].address, "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB");
  assert.equal(formatRawUnits(2500_500000n, 6), 2500.5);
  assert.equal(formatRawUnits(500000000000000000n, 18), 0.5);
});

test("createWdkLedgerMiddleware records transfer & quote events with zero seed/key leakage", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wdk-ledger-test-"));
  const ledgerPath = join(dir, "audit.jsonl");

  try {
    const captured: LedgerEntry[] = [];
    const mw = createWdkLedgerMiddleware({
      ledgerPath,
      captureQuotes: true,
      onEntry: (e) => captured.push(e),
    });

    const mockAccount = {
      seedPhrase: "TOP_SECRET_NEVER_LOG_THIS_MNEMONIC",
      privateKey: "0xdeadbeef_never_log",
      async getAddress() {
        return "0x1B40cF5A22e70dd49faa7f5Ecf103E8E905eeC7D";
      },
      async quoteTransfer(..._args: unknown[]) {
        return { fee: 21000n * 10_000_000_000n };
      },
      async transfer(..._args: unknown[]) {
        return { hash: "0xabc123def456", fee: 45000n * 10_000_000_000n };
      },
    };

    const wrapped = (await mw(mockAccount as never, {
      blockchain: "ethereum",
      index: 0,
      path: "m/44'/60'/0'/0/0",
    })) as unknown as typeof mockAccount;

    await wrapped.quoteTransfer({
      token: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
      recipient: "0x9999999999999999999999999999999999999999",
      amount: 125_000000n,
    });

    await wrapped.transfer(
      {
        token: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
        recipient: "0x9999999999999999999999999999999999999999",
        amount: 125_000000n,
      },
      { memo: "INV-2026-042" }
    );

    assert.equal(captured.length, 2);
    assert.equal(captured[0].direction, "QUOTE");
    assert.equal(captured[1].direction, "OUTFLOW");
    assert.equal(captured[1].assetSymbol, "USDt");
    assert.equal(captured[1].amount, 125);
    assert.equal(captured[1].memo, "INV-2026-042");

    const diskRaw = readFileSync(ledgerPath, "utf8");
    assert.ok(!diskRaw.includes("TOP_SECRET_NEVER_LOG_THIS_MNEMONIC"));
    assert.ok(!diskRaw.includes("0xdeadbeef_never_log"));

    const loaded = loadJsonlLedger(ledgerPath);
    assert.equal(loaded.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Trial balance and Xero / QuickBooks / Double-Entry CSV exports balance and neutralize formulas", () => {
  const entries: LedgerEntry[] = [
    {
      id: "eth:1",
      timestampIso: "2026-12-29T06:00:00.000Z",
      chain: "ethereum",
      address: "0x1B40cF5A22e70dd49faa7f5Ecf103E8E905eeC7D",
      direction: "INFLOW",
      assetSymbol: "USDt",
      assetContract: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
      amount: 1500,
      usdValue: 1500,
      feeAssetSymbol: "ETH",
      feeAmount: 0,
      feeUsd: 0,
      counterparty: "0x1111111111111111111111111111111111111111",
      txHash: "0xaaa111",
      explorerUrl: "https://etherscan.io/tx/0xaaa111",
      memo: "=HYPERLINK(\"http://evil\")",
      source: "onchain_rpc",
    },
    {
      id: "eth:2",
      timestampIso: "2026-12-29T07:00:00.000Z",
      chain: "ethereum",
      address: "0x1B40cF5A22e70dd49faa7f5Ecf103E8E905eeC7D",
      direction: "OUTFLOW",
      assetSymbol: "USDt",
      assetContract: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
      amount: 400,
      usdValue: 400,
      feeAssetSymbol: "ETH",
      feeAmount: 0.001,
      feeUsd: 1.6,
      counterparty: "0x2222222222222222222222222222222222222222",
      txHash: "0xbbb222",
      explorerUrl: "https://etherscan.io/tx/0xbbb222",
      memo: "Vendor payout",
      source: "onchain_rpc",
    },
  ];

  const tb = computeTrialBalance(entries);
  assert.equal(tb.isBalanced, true);
  assert.equal(tb.byAssetNet.USDt, 1100);
  assert.equal(tb.totalGasFeeUsd, 1.6);
  assert.equal(tb.totalDoubleEntryDebitsUsd, tb.totalDoubleEntryCreditsUsd);

  assert.equal(escapeCsvCell("=CMD()"), "'=CMD()");
  assert.equal(escapeCsvCell(-42.5), "-42.5");

  const xero = toXeroCsv(entries);
  assert.ok(xero.startsWith("Date,Amount,Payee,Description,Reference\n"));
  assert.ok(xero.includes("1500"));
  assert.ok(xero.includes("-400"));

  const qb = toQuickBooksCsv(entries);
  assert.ok(qb.startsWith("Date,Description,Credit,Debit\n"));

  const de = toDoubleEntryCsv(entries);
  assert.ok(de.includes("1010,Digital Asset Treasury (USDt)"));
  assert.ok(de.includes("5100,Network Gas Expense (ETH)"));
});

test("MCP JSON-RPC server exposes initialize, tools/list, and wdk_list_supported_chains", async () => {
  const initRes = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize" });
  assert.ok(initRes && "result" in initRes);

  const listRes = (await handleMcpRequest({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
  })) as { result: { tools: Array<{ name: string }> } };
  const toolNames = listRes.result.tools.map((t) => t.name);
  assert.deepEqual(toolNames, [
    "wdk_list_supported_chains",
    "wdk_treasury_snapshot",
    "wdk_reconcile_transfers",
    "wdk_export_jsonl_ledger",
  ]);

  const callRes = (await handleMcpRequest({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "wdk_list_supported_chains", arguments: {} },
  })) as { result: { content: Array<{ text: string }> } };
  assert.ok(callRes.result.content[0].text.includes("0xdAC17F958D2ee523a2206206994597C13D831ec7"));
});

test("StaticPricingProvider pins USDt to 1.0 USD", async () => {
  const p = new StaticPricingProvider({ ETH: 2000, XAUT: 3500 });
  const spots = await p.getSpotPricesUsd(["USDT", "ETH", "XAUT"]);
  assert.equal(spots.USDT, 1.0);
  assert.equal(spots.ETH, 2000);
  assert.equal(spots.XAUT, 3500);
});
