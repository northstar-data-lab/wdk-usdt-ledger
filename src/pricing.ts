import { BitfinexPricingClient } from "@tetherto/wdk-pricing-bitfinex-http";

export interface PricingProvider {
  getSpotPricesUsd(symbols: string[]): Promise<Record<string, number>>;
}

/**
 * Live spot pricing provider backed by Tether's official @tetherto/wdk-pricing-bitfinex-http
 * client. USDt is pegged at 1.0 USD as the accounting reporting unit; volatile assets
 * (ETH, SOL, XAUT, POL) are fetched live from Bitfinex public tickers.
 */
export class WdkBitfinexPricingProvider implements PricingProvider {
  private readonly client: BitfinexPricingClient;
  private readonly cache = new Map<string, number>();

  constructor(client?: BitfinexPricingClient) {
    this.client = client ?? new BitfinexPricingClient();
  }

  async getSpotPricesUsd(symbols: string[]): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    const unique = [...new Set(symbols.map((s) => s.toUpperCase()))];

    await Promise.all(
      unique.map(async (sym) => {
        if (sym === "USDT" || sym === "USD" || sym === "USDT0") {
          out[sym] = 1.0;
          return;
        }
        const cached = this.cache.get(sym);
        if (cached !== undefined) {
          out[sym] = cached;
          return;
        }
        try {
          const price = await this.client.getCurrentPrice(sym, "USD");
          if (typeof price === "number" && Number.isFinite(price) && price > 0) {
            this.cache.set(sym, price);
            out[sym] = price;
          }
        } catch {
          // Graceful degradation: leave unpriced if a chain native symbol is unlisted on Bitfinex
        }
      })
    );

    return out;
  }
}

export class StaticPricingProvider implements PricingProvider {
  constructor(private readonly prices: Record<string, number>) {}

  async getSpotPricesUsd(symbols: string[]): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const s of symbols) {
      const key = s.toUpperCase();
      if (key === "USDT" || key === "USDT0" || key === "USD") {
        out[key] = 1.0;
      } else if (this.prices[key] !== undefined) {
        out[key] = this.prices[key];
      }
    }
    return out;
  }
}
