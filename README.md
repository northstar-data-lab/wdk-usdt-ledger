# `wdk-usdt-ledger`

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)
[![Built on Tether WDK](https://img.shields.io/badge/Built%20on-Tether%20WDK-26A17B.svg)](https://wdk.tether.io/)
[![Node >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)]()

**Zero-custody multi-chain USDt / USDt0 / XAUt treasury auditor, native `@tetherto/wdk` audit middleware, Xero & QuickBooks CSV exporter, and read-only AI Agent MCP Server.**

Built directly on Tether's official Wallet Development Kit packages:
- `@tetherto/wdk` — native account middleware hook (`wdk.registerMiddleware(...)`)
- `@tetherto/wdk-wallet-evm` — `WalletAccountReadOnlyEvm` (Ethereum, Arbitrum, Polygon, Optimism)
- `@tetherto/wdk-wallet-solana` — `WalletAccountReadOnlySolana` (Solana SPL USDt)
- `@tetherto/wdk-pricing-bitfinex-http` — `BitfinexPricingClient` (live USD mark-to-market spot pricing for `ETH`, `SOL`, `XAUt`, `POL`, `USDt`)

---

## Why `wdk-usdt-ledger`?

Teams, SMEs, and autonomous agents adopting Tether's **WDK** for self-custodial USDt / XAUt payments still face a last-mile accounting gap:

1. **Fragmented multi-chain balances**: USDt (`ERC-20`, `USDt0` on L2s, `SPL` on Solana) and `XAUt` live across chains with heterogeneous decimals and native gas tokens.
2. **Gas expense blindness**: Standard block-explorer CSV exports drop exact `gasUsed * effectiveGasPrice` (EVM) or `baseFee + priorityFee + failedTxBurn` (Solana) and fail to value native gas expenses in USD for bookkeeping.
3. **Custody risk for finance teams & AI agents**: Finance operators, bookkeepers, and local AI agents (including **QVAC**) need read-only audit access without ever loading a BIP-39 seed phrase or private key.

`wdk-usdt-ledger` solves all three while remaining **100% local-first, open-source (Apache-2.0), and strictly zero-custody**.

---

## Core Capabilities

| Module | What It Does | Security Guarantee |
| :--- | :--- | :--- |
| **Multi-Chain Snapshot (`snapshot`)** | Queries native gas + USDt + XAUt across Ethereum, Arbitrum, Polygon, Optimism & Solana via WDK read-only accounts + live Bitfinex USD pricing | Public addresses only; zero keys |
| **On-Chain Reconciler (`reconcile`)** | Scans EVM `ERC-20 Transfer` logs + WDK `getTransactionReceipt()` gas fees, and Solana SPL USDt deltas + fee burns, producing a balanced Double-Entry Trial Balance | 100% read-only JSON-RPC |
| **WDK Audit Middleware (`createWdkLedgerMiddleware`)** | Drops into `wdk.registerMiddleware(chain, ...)` to emit append-only JSONL accounting records on `transfer`, `sendTransaction`, `quoteTransfer`, and `quoteSendTransaction` | Explicitly refuses to read or log `seed`, `mnemonic`, `privateKey`, or `signer` |
| **Accounting Exporters** | 1-click **Xero Bank Statement CSV**, **QuickBooks Online CSV**, **Balanced Double-Entry Journal CSV** (`Dr == Cr`), **Markdown**, and **JSON** | RFC-4180 escaped + spreadsheet formula-injection neutralized |
| **Zero-Custody MCP Server (`wdk-usdt-ledger-mcp`)** | Zero-dependency JSON-RPC 2.0 stdio MCP server exposing 4 read-only tools for QVAC / Claude / Cursor | Strictly read-only; no signing methods exposed |

---

## Quick Start

```bash
git clone https://github.com/northstar-data-lab/wdk-usdt-ledger.git
cd wdk-usdt-ledger
npm install
npm test
```

### 1. Live Multi-Chain Treasury Snapshot (Zero Keys Required)

```bash
node dist/src/cli.js snapshot \
  --evm 0x5754284f345afc66a98fbB0a0Afe71e0F007B949 \
  --chains ethereum \
  --format md
```

Verified live mainnet output (2026-12-29):
```markdown
# WDK Multi-Chain USDt / XAUt Treasury Snapshot

- Pricing Source: `@tetherto/wdk-pricing-bitfinex-http`
- Grand Total (USD): **$2,906,752,729.68**

| Chain | Address | Asset | Balance | Spot USD | Value (USD) |
| :--- | :--- | :--- | ---: | ---: | ---: |
| Ethereum Mainnet | `0x5754284f...07B949` | ETH | 0.204423 | $1574.5000 | $321.86 |
| Ethereum Mainnet | `0x5754284f...07B949` | USDt | 2,625,334,220.790027 | $1.0000 | $2,625,334,220.79 |
| Ethereum Mainnet | `0x5754284f...07B949` | XAUt | 77,994.065468 | $3608.2000 | $281,418,187.02 |
```

### 2. Reconcile Live USDt Transfers & Export Xero / QuickBooks / Double-Entry CSV

```bash
# Markdown trial balance with live gas fee valuation
node dist/src/cli.js reconcile \
  --chain ethereum \
  --address 0x0e2400db6e35c8ef7d2bc2533ba7113b43042eef \
  --blocks 10 \
  --format md

# Export directly to Xero Bank Statement CSV
node dist/src/cli.js reconcile \
  --chain ethereum \
  --address 0x0e2400db6e35c8ef7d2bc2533ba7113b43042eef \
  --blocks 10 \
  --format xero \
  --out usdt_xero.csv
```

### 3. Drop-In `@tetherto/wdk` Audit Middleware

```ts
import WDK from "@tetherto/wdk";
import WalletManagerEvm from "@tetherto/wdk-wallet-evm";
import { createWdkLedgerMiddleware } from "wdk-usdt-ledger";

const wdk = new WDK(seedPhrase)
  .registerWallet("ethereum", WalletManagerEvm, {
    provider: "https://ethereum-rpc.publicnode.com",
  })
  .registerMiddleware(
    "ethereum",
    createWdkLedgerMiddleware({
      ledgerPath: "./logs/wdk-audit-ledger.jsonl",
      captureQuotes: true,
    })
  );
```

Convert middleware JSONL logs into accounting books anytime:
```bash
node dist/src/cli.js export-jsonl --input ./logs/wdk-audit-ledger.jsonl --format double-entry
```

### 4. Zero-Custody AI Agent MCP Server (stdio JSON-RPC 2.0)

```json
{
  "mcpServers": {
    "wdk-usdt-ledger": {
      "command": "node",
      "args": ["/path/to/wdk-usdt-ledger/dist/src/mcp.js"]
    }
  }
}
```

Exposed read-only MCP tools:
- `wdk_list_supported_chains`
- `wdk_treasury_snapshot`
- `wdk_reconcile_transfers`
- `wdk_export_jsonl_ledger`

---

## Roadmap (Milestone 2)

- [ ] Extend WDK read-only reconciliation to **TRON** (`@tetherto/wdk-wallet-tron`) and **TON** (`@tetherto/wdk-wallet-ton`) USDt Jetton/TRC-20 transfers.
- [ ] Historical timestamp-matched FX gas expense valuation via `BitfinexPricingClient.getHistoricalPrice()`.
- [ ] Multi-wallet entity consolidation & inter-wallet transfer netting (eliminating internal sweeps from revenue/expense lines).
- [ ] Publish signed npm package (`wdk-usdt-ledger`) + developer integration guide for WDK Docs.

---

## License

Apache License 2.0 — Copyright © 2026 [Northstar Data Lab](https://github.com/northstar-data-lab).
