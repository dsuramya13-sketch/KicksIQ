import {
  NormalizedShoeProduct,
  RawDiscoveredListing,
  normalizeDiscoveredListing,
} from "./productNormalizer";
import { deduplicateAndGroupOffers } from "./productDeduplication";

export interface ShoeSearchQuery {
  keywords?: string;
  brand?: string;
  ukSize?: number;
  maxPrice?: number;
  minPrice?: number;
  category?: string;
  purpose?: string;
  style?: string;
  color?: string;
  page?: number;
  pageSize?: number;
}

export interface SearchProvider {
  name: string;
  enabled: boolean;
  search(queryString: string): Promise<RawDiscoveredListing[]>;
}

/**
 * Provider 1: Serper.dev Google Shopping India API (fast, structured Google Shopping JSON
 * with product thumbnails, INR prices, seller names, and direct product links).
 * API key stays strictly on the backend via process.env.SERPER_API_KEY.
 */
export class SerperGoogleShoppingProvider implements SearchProvider {
  name = "Serper Google Shopping India";
  enabled = Boolean(process.env.SERPER_API_KEY);

  async search(queryString: string): Promise<RawDiscoveredListing[]> {
    const apiKey = process.env.SERPER_API_KEY;
    if (!apiKey) return [];

    const res = await fetch("https://google.serper.dev/shopping", {
      method: "POST",
      headers: {
        "X-API-KEY": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        q: `${queryString} buy online India`,
        gl: "in",
        hl: "en",
        num: 20,
      }),
    });

    if (!res.ok) {
      throw new Error(`Serper Shopping API error: HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      shopping?: Array<{
        title?: string;
        source?: string;
        link?: string;
        price?: string;
        imageUrl?: string;
        rating?: number;
        ratingCount?: number;
      }>;
    };

    return (data.shopping || []).map((item) => ({
      title: item.title || "",
      price: item.price || 0,
      image_url: item.imageUrl || "",
      product_url: item.link || "",
      retailer: item.source || "Indian Store",
      seller: item.source || "Indian Store",
      source: "Google Shopping India (Serper)",
      in_stock: true,
    }));
  }
}

/**
 * Provider 2: SerpApi Google Shopping India Engine (structured Google Shopping JSON).
 * API key stays strictly on the backend via process.env.SERPAPI_API_KEY.
 */
export class SerpApiGoogleShoppingProvider implements SearchProvider {
  name = "SerpApi Google Shopping India";
  enabled = Boolean(process.env.SERPAPI_API_KEY);

  async search(queryString: string): Promise<RawDiscoveredListing[]> {
    const apiKey = process.env.SERPAPI_API_KEY;
    if (!apiKey) return [];

    const url = new URL("https://serpapi.com/search.json");
    url.searchParams.set("engine", "google_shopping");
    url.searchParams.set("q", `${queryString} shoes India`);
    url.searchParams.set("gl", "in");
    url.searchParams.set("hl", "en");
    url.searchParams.set("api_key", apiKey);

    const res = await fetch(url.toString());
    if (!res.ok) {
      throw new Error(`SerpApi Shopping error: HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      shopping_results?: Array<{
        title?: string;
        source?: string;
        link?: string;
        product_link?: string;
        extracted_price?: number;
        price?: string;
        thumbnail?: string;
      }>;
    };

    return (data.shopping_results || []).map((item) => ({
      title: item.title || "",
      price: item.extracted_price || item.price || 0,
      image_url: item.thumbnail || "",
      product_url: item.link || item.product_link || "",
      retailer: item.source || "Indian Store",
      seller: item.source || "Indian Store",
      source: "Google Shopping India (SerpApi)",
      in_stock: true,
    }));
  }
}

/**
 * Provider 3: Official Brand Storefront Public Product Feeds (Shopify / D2C JSON endpoints
 * for Red Tape, Comet, Campus, Neeman's, Thaely, Ludic, 7-10, Yoho, etc.)
 */
export class OfficialBrandFeedProvider implements SearchProvider {
  name = "Official Indian Brand Feeds";
  enabled = true;

  private readonly storefronts = [
    { brand: "Comet", domain: "https://www.wearcomet.com", retailer: "Comet Official" },
    { brand: "Red Tape", domain: "https://redtape.com", retailer: "Red Tape Official" },
    { brand: "Campus", domain: "https://www.campusshoes.com", retailer: "Campus Official" },
    { brand: "Neeman's", domain: "https://neemans.com", retailer: "Neeman's Official" },
    { brand: "Thaely", domain: "https://thaely.com", retailer: "Thaely Official" },
    { brand: "Ludic", domain: "https://ludic.life", retailer: "Ludic Official" },
    { brand: "Yoho", domain: "https://yoholife.in", retailer: "Yoho Official" },
  ];

  async search(queryString: string): Promise<RawDiscoveredListing[]> {
    const qLower = queryString.toLowerCase();
    const targets = this.storefronts.filter(
      (s) => qLower.includes(s.brand.toLowerCase()) || qLower.includes("sneaker") || qLower.includes("shoe")
    );

    const results: RawDiscoveredListing[] = [];
    for (const store of targets.slice(0, 4)) {
      try {
        const res = await fetch(`${store.domain}/products.json?limit=15`, {
          headers: { "User-Agent": "SH0EFIN-DiscoveryBot/1.0" },
        });
        if (!res.ok) continue;
        const data = (await res.json()) as {
          products?: Array<{
            title?: string;
            handle?: string;
            product_type?: string;
            images?: Array<{ src?: string }>;
            variants?: Array<{ sku?: string; price?: string; compare_at_price?: string; option1?: string; available?: boolean }>;
          }>;
        };

        for (const p of data.products || []) {
          if (!p.title || !p.handle) continue;
          const v0 = p.variants?.[0];
          const sizes = (p.variants || [])
            .filter((v) => v.available !== false && v.option1)
            .map((v) => Number(String(v.option1).replace(/[^0-9.]/g, "")))
            .filter((n) => n >= 5 && n <= 12);

          results.push({
            title: p.title,
            brand: store.brand,
            sku: v0?.sku || undefined,
            category: p.product_type || "Sneakers",
            price: v0?.price || 0,
            original_price: v0?.compare_at_price || v0?.price || 0,
            sizes: sizes.length > 0 ? sizes : [6, 7, 8, 9, 10],
            image_url: p.images?.[0]?.src || "",
            additional_images: (p.images || []).slice(1, 4).map((im) => im.src || "").filter(Boolean),
            product_url: `${store.domain}/products/${p.handle}`,
            retailer: store.retailer,
            seller: store.retailer,
            source: `Official Feed (${store.domain})`,
            in_stock: p.variants?.some((v) => v.available !== false) ?? true,
          });
        }
      } catch {
        // Continue gracefully if one storefront is unreachable
      }
    }
    return results;
  }
}

export class ShoeSearchService {
  private providers: SearchProvider[];
  private cache = new Map<string, { expiresAt: number; items: NormalizedShoeProduct[] }>();
  private readonly cacheTtlMs = 1000 * 60 * 30; // 30-minute search cache
  private requestTimestamps: number[] = [];
  private readonly maxRequestsPerMinute = 30;

  public metrics = {
    apiCalls: 0,
    cacheHits: 0,
    failedRequests: 0,
    recentLogs: [] as Array<{ timestamp: string; query: string; provider: string; count: number }>,
  };

  constructor(providers?: SearchProvider[]) {
    this.providers = providers || [
      new SerperGoogleShoppingProvider(),
      new SerpApiGoogleShoppingProvider(),
      new OfficialBrandFeedProvider(),
    ];
  }

  public registerProvider(provider: SearchProvider): void {
    this.providers.push(provider);
  }

  private enforceRateLimit(): boolean {
    const now = Date.now();
    this.requestTimestamps = this.requestTimestamps.filter((t) => now - t < 60_000);
    if (this.requestTimestamps.length >= this.maxRequestsPerMinute) return false;
    this.requestTimestamps.push(now);
    return true;
  }

  public buildSearchQueryText(q: ShoeSearchQuery): string {
    const parts: string[] = [];
    if (q.brand && q.brand !== "All") parts.push(q.brand);
    if (q.keywords) parts.push(q.keywords);
    if (q.style && q.style !== "All") parts.push(q.style);
    if (q.purpose && q.purpose !== "All") parts.push(`${q.purpose} shoes`);
    if (q.color && q.color !== "All") parts.push(q.color);
    if (q.ukSize) parts.push(`UK ${q.ukSize}`);
    if (q.maxPrice && q.maxPrice < 25000) parts.push(`under ₹${q.maxPrice}`);
    return parts.join(" ").trim() || "trending sneakers India";
  }

  async discover(
    query: ShoeSearchQuery,
    cachedCatalog: NormalizedShoeProduct[],
    knownBrands: string[]
  ): Promise<{ products: NormalizedShoeProduct[]; fromCache: boolean }> {
    const queryText = this.buildSearchQueryText(query);
    const cacheKey = queryText.toLowerCase();
    const cachedHit = this.cache.get(cacheKey);

    if (cachedHit && cachedHit.expiresAt > Date.now()) {
      this.metrics.cacheHits++;
      return { products: cachedHit.items, fromCache: true };
    }

    const discoveredRaw: RawDiscoveredListing[] = [];

    if (this.enforceRateLimit()) {
      for (const provider of this.providers.filter((p) => p.enabled)) {
        try {
          this.metrics.apiCalls++;
          const rows = await provider.search(queryText);
          discoveredRaw.push(...rows);
          this.metrics.recentLogs.unshift({
            timestamp: new Date().toISOString(),
            query: queryText,
            provider: provider.name,
            count: rows.length,
          });
        } catch {
          this.metrics.failedRequests++;
        }
      }
    }

    const normalizedFresh = discoveredRaw
      .map((r) => normalizeDiscoveredListing(r, knownBrands))
      .filter((x): x is NormalizedShoeProduct => x !== null);

    const merged = deduplicateAndGroupOffers([...cachedCatalog, ...normalizedFresh]);
    this.cache.set(cacheKey, { expiresAt: Date.now() + this.cacheTtlMs, items: merged });

    return { products: merged, fromCache: false };
  }
}
