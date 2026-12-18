import {
  NormalizedShoeProduct,
  RawDiscoveredListing,
  normalizeDiscoveredListing,
  normalizeUkSize,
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
  search(queryString: string, page?: number, pageSize?: number): Promise<RawDiscoveredListing[]>;
}

const DEFAULT_PAGE_SIZE = 24;
const MAX_PAGE_SIZE = 100;

function safePage(value: number | undefined): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value as number)) : 1;
}

function safePageSize(value: number | undefined): number {
  return Number.isFinite(value) ? Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(value as number))) : DEFAULT_PAGE_SIZE;
}

function parsePrice(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const parsed = Number(String(value ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

function matchesQuery(product: NormalizedShoeProduct, query: ShoeSearchQuery): boolean {
  if (!product || typeof product !== "object") return false;
  const brandName = String(product.brand_name || "").toLowerCase();
  const price = parsePrice(product.price);
  const category = String(product.category || "").toLowerCase();
  const color = String(product.color || "").toLowerCase();
  const purposes = Array.isArray(product.purpose) ? product.purpose : [];
  const styles = Array.isArray(product.style) ? product.style : [];
  const brand = String(query.brand || "").trim().toLowerCase();
  if (brand && brand !== "all" && brandName !== brand) return false;
  if (!price || (query.minPrice !== undefined && price < query.minPrice) || (query.maxPrice !== undefined && price > query.maxPrice)) return false;
  if (query.category && query.category !== "All" && !category.includes(query.category.toLowerCase())) return false;
  if (query.purpose && query.purpose !== "All" && !purposes.some((item) => String(item).toLowerCase() === query.purpose!.toLowerCase())) return false;
  if (query.style && query.style !== "All" && !styles.some((item) => String(item).toLowerCase() === query.style!.toLowerCase())) return false;
  if (query.color && query.color !== "All" && !color.includes(query.color.toLowerCase())) return false;
  if (query.ukSize !== undefined && query.ukSize !== null) {
    const sizeList = Array.isArray(product.sizes_available) ? product.sizes_available : [];
    if (sizeList.length > 0 && !sizeList.some((size) => Math.abs(Number(size) - (query.ukSize as number)) <= 1)) return false;
  }
  const tokens = String(query.keywords || "")
    .toLowerCase()
    .replace(/₹|under|for|best|shoes?|sneakers?|footwear|brands?|india|buy|online|uk\s*\d+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 2 && !/^\d+(?:\.\d+)?$/.test(token));
  if (tokens.length) {
    const blob = `${product.product_name || ""} ${brandName} ${product.model || ""} ${color} ${category} ${product.retailer || ""} ${purposes.join(" ")} ${styles.join(" ")}`.toLowerCase();
    const matches = tokens.filter((token) => blob.includes(token)).length;
    if (matches === 0 || (tokens.length > 1 && matches / tokens.length < 0.5)) return false;
  }
  return true;
}

/** Google Shopping results are fetched on the server; API keys are never sent to the browser. */
export class SerperGoogleShoppingProvider implements SearchProvider {
  name = "Serper Google Shopping India";
  enabled = Boolean(process.env.SERPER_API_KEY);

  async search(queryString: string, page = 1, pageSize = 20): Promise<RawDiscoveredListing[]> {
    const apiKey = process.env.SERPER_API_KEY;
    if (!apiKey) return [];
    const response = await fetch("https://google.serper.dev/shopping", {
      method: "POST",
      headers: { "X-API-KEY": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ q: `${queryString} buy online India`, gl: "in", hl: "en", num: Math.min(100, pageSize), page }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`Serper Shopping API error: HTTP ${response.status}`);
    const data = await response.json() as { shopping?: Array<{ title?: string; source?: string; link?: string; price?: string; imageUrl?: string }> };
    return (data.shopping || []).map((item) => ({
      title: item.title || "", price: item.price || 0, image_url: item.imageUrl || "",
      product_url: item.link || "", retailer: item.source || "Indian Store", seller: item.source || "Indian Store",
      source: "Google Shopping India (Serper)", in_stock: true,
    }));
  }
}

export class SerpApiGoogleShoppingProvider implements SearchProvider {
  name = "SerpApi Google Shopping India";
  enabled = Boolean(process.env.SERPAPI_API_KEY);

  async search(queryString: string, page = 1): Promise<RawDiscoveredListing[]> {
    const apiKey = process.env.SERPAPI_API_KEY;
    if (!apiKey) return [];
    const url = new URL("https://serpapi.com/search.json");
    url.searchParams.set("engine", "google_shopping");
    url.searchParams.set("q", `${queryString} shoes India`);
    url.searchParams.set("gl", "in");
    url.searchParams.set("hl", "en");
    url.searchParams.set("start", String((page - 1) * 20));
    url.searchParams.set("api_key", apiKey);
    const response = await fetch(url.toString(), { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`SerpApi Shopping error: HTTP ${response.status}`);
    const data = await response.json() as { shopping_results?: Array<{ title?: string; source?: string; link?: string; product_link?: string; extracted_price?: number; price?: string; thumbnail?: string }> };
    return (data.shopping_results || []).map((item) => ({
      title: item.title || "", price: item.extracted_price || item.price || 0, image_url: item.thumbnail || "",
      product_url: item.link || item.product_link || "", retailer: item.source || "Indian Store",
      seller: item.source || "Indian Store", source: "Google Shopping India (SerpApi)", in_stock: true,
    }));
  }
}

/** Public Shopify storefront feeds; unavailable stores are logged and do not erase cached records. */
export class OfficialBrandFeedProvider implements SearchProvider {
  name = "Official Indian Brand Feeds";
  enabled = true;
  private storeCache = new Map<string, { expiresAt: number; items: RawDiscoveredListing[] }>();
  private readonly storeCacheTtlMs = 1000 * 60 * 10;
  private readonly storefronts = [
    { brand: "Comet", domain: "https://www.wearcomet.com", retailer: "Comet Official" },
    { brand: "Red Tape", domain: "https://redtape.com", retailer: "Red Tape Official" },
    { brand: "Campus", domain: "https://www.campusshoes.com", retailer: "Campus Official" },
    { brand: "Neeman's", domain: "https://neemans.com", retailer: "Neeman's Official" },
    { brand: "Thaely", domain: "https://thaely.com", retailer: "Thaely Official" },
    { brand: "Ludic", domain: "https://ludic.life", retailer: "Ludic Official" },
    { brand: "Yoho", domain: "https://yoholife.in", retailer: "Yoho Official" },
    { brand: "7-10", domain: "https://7-10.in", retailer: "7-10 Official" },
    { brand: "Gully Labs", domain: "https://gullylabs.com", retailer: "Gully Labs Official" },
    { brand: "Asian", domain: "https://www.asianfootwears.com", retailer: "Asian Official" },
    { brand: "Bacca Bucci", domain: "https://baccabucci.com", retailer: "Bacca Bucci Official" },
    { brand: "CHNKS", domain: "https://chnks.in", retailer: "CHNKS Official" },
  ];

  async search(queryString: string, page = 1, pageSize = 100): Promise<RawDiscoveredListing[]> {
    this.lastErrors = [];
    const qLower = queryString.toLowerCase();
    const brandTargets = this.storefronts.filter((store) => qLower.includes(store.brand.toLowerCase()));
    const targets = brandTargets.length ? brandTargets : this.storefronts;
    const perStoreLimit = Math.min(250, Math.max(pageSize, 50));

    const storeResults = await Promise.allSettled(targets.map(async (store) => {
      const cacheKey = `${store.domain}::${page}::${perStoreLimit}`;
      const cached = this.storeCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) return cached.items;

      const endpoint = new URL(`${store.domain}/products.json`);
      endpoint.searchParams.set("limit", String(perStoreLimit));
      endpoint.searchParams.set("page", String(page));
      const response = await fetch(endpoint.toString(), {
        headers: { "User-Agent": "SH0EFIN-DiscoveryBot/1.0" },
        signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json() as { products?: Array<{
        title?: string; handle?: string; product_type?: string; images?: Array<{ id?: number | string; src?: string }>;
        variants?: Array<{ sku?: string; price?: string; compare_at_price?: string; option1?: string; option2?: string; option3?: string; image_id?: number | string; available?: boolean }>;
      }> };
      const items: RawDiscoveredListing[] = [];
      for (const product of data.products || []) {
        if (!product.title || !product.handle) continue;
        const variants = product.variants || [];
        const availableVariants = variants.filter((variant) => variant.available !== false);
        const firstAvailable = availableVariants[0] || variants[0];
        const variantOptions = [firstAvailable?.option1, firstAvailable?.option2, firstAvailable?.option3].map((value) => String(value || ""));
        const variantColor = variantOptions.find((value) => /\b(black|white|grey|gray|blue|navy|red|green|olive|brown|tan|beige|cream|orange|yellow|pink|purple)\b/i.test(value));
        const variantImage = firstAvailable?.image_id
          ? (product.images || []).find((image) => String(image.id) === String(firstAvailable.image_id))
          : undefined;
        const sizes = availableVariants.flatMap((variant) => [variant.option1, variant.option2, variant.option3])
          .map(normalizeUkSize)
          .filter((size): size is number => size !== null);
        items.push({
          title: product.title, brand: store.brand, sku: firstAvailable?.sku,
          category: product.product_type || "Footwear", price: firstAvailable?.price || 0,
          original_price: firstAvailable?.compare_at_price || firstAvailable?.price || 0,
          sizes, color: variantColor || undefined,
          image_url: variantImage?.src || (!variantColor ? product.images?.[0]?.src || "" : ""),
          additional_images: variantColor ? [] : (product.images || []).slice(1).map((image) => image.src || "").filter(Boolean),
          product_url: `${store.domain}/products/${product.handle}`, retailer: store.retailer,
          seller: store.retailer, source: `Official Feed (${store.domain})`, in_stock: availableVariants.length > 0,
        });
      }
      this.storeCache.set(cacheKey, { expiresAt: Date.now() + this.storeCacheTtlMs, items });
      return items;
    }));

    const results: RawDiscoveredListing[] = [];
    storeResults.forEach((result, index) => {
      if (result.status === "fulfilled") results.push(...result.value);
      else {
        const message = `${targets[index].brand}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`;
        this.lastErrors.push(message);
        console.warn(`ShoeFin official feed failed: ${message}`);
      }
    });
    return results;
  }

  public lastErrors: string[] = [];
}

export class ShoeSearchService {
  private providers: SearchProvider[];
  private cache = new Map<string, { expiresAt: number; items: NormalizedShoeProduct[]; hasMore: boolean }>();
  private queryCache = new Map<string, { expiresAt: number; items: NormalizedShoeProduct[] }>();
  private readonly cacheTtlMs = 1000 * 60 * 10;
  private requestTimestamps: number[] = [];
  private readonly maxRequestsPerMinute = 30;
  public metrics = { apiCalls: 0, cacheHits: 0, failedRequests: 0, recentLogs: [] as Array<{ timestamp: string; query: string; provider: string; count: number; error?: string }> };

  constructor(providers?: SearchProvider[]) {
    this.providers = providers || [new SerperGoogleShoppingProvider(), new SerpApiGoogleShoppingProvider(), new OfficialBrandFeedProvider()];
  }

  public registerProvider(provider: SearchProvider): void { this.providers.push(provider); }

  private enforceRateLimit(): boolean {
    const now = Date.now();
    this.requestTimestamps = this.requestTimestamps.filter((time) => now - time < 60_000);
    if (this.requestTimestamps.length >= this.maxRequestsPerMinute) return false;
    this.requestTimestamps.push(now);
    return true;
  }

  public buildSearchQueryText(query: ShoeSearchQuery): string {
    const parts: string[] = [];
    if (query.brand && query.brand !== "All") parts.push(query.brand);
    if (query.keywords) parts.push(query.keywords);
    if (query.style && query.style !== "All") parts.push(query.style);
    if (query.purpose && query.purpose !== "All") parts.push(`${query.purpose} shoes`);
    if (query.color && query.color !== "All") parts.push(query.color);
    if (query.ukSize) parts.push(`UK ${query.ukSize}`);
    if (query.maxPrice !== undefined && query.maxPrice < 25000) parts.push(`under ₹${query.maxPrice}`);
    if (query.minPrice !== undefined && query.minPrice > 0) parts.push(`above ₹${query.minPrice}`);
    return parts.join(" ").trim() || "trending sneakers India";
  }

  async discover(query: ShoeSearchQuery, cachedCatalog: NormalizedShoeProduct[], knownBrands: string[]): Promise<{
    products: NormalizedShoeProduct[]; fromCache: boolean; total: number; page: number; pageSize: number; hasMore: boolean;
  }> {
    const page = safePage(query.page);
    const pageSize = safePageSize(query.pageSize);
    const queryText = this.buildSearchQueryText(query);
    const cacheKey = `${queryText.toLowerCase()}::${JSON.stringify({ minPrice: query.minPrice, maxPrice: query.maxPrice, category: query.category, purpose: query.purpose, style: query.style, color: query.color })}`;
    const cachedHit = this.cache.get(`${cacheKey}::${page}::${pageSize}`);
    const queryHit = this.queryCache.get(cacheKey);
    if (cachedHit && cachedHit.expiresAt > Date.now()) {
      this.metrics.cacheHits++;
      const matching = cachedHit.items.filter((product) => matchesQuery(product, query));
      const start = (page - 1) * pageSize;
      return { products: matching.slice(start, start + pageSize), fromCache: true, total: matching.length, page, pageSize, hasMore: cachedHit.hasMore };
    }

    const discoveredRaw: RawDiscoveredListing[] = [];
    const enabledProviders = this.providers.filter((provider) => provider.enabled);
    if (enabledProviders.length && this.enforceRateLimit()) {
      const providerResults = await Promise.allSettled(enabledProviders.map(async (provider) => {
        this.metrics.apiCalls++;
        const rows = await provider.search(queryText, page, pageSize);
        this.metrics.recentLogs.unshift({ timestamp: new Date().toISOString(), query: queryText, provider: provider.name, count: rows.length });
        return rows;
      }));
      providerResults.forEach((result, index) => {
        if (result.status === "fulfilled") discoveredRaw.push(...result.value);
        else {
          this.metrics.failedRequests++;
          const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
          this.metrics.recentLogs.unshift({ timestamp: new Date().toISOString(), query: queryText, provider: enabledProviders[index].name, count: 0, error: message });
          console.error(`ShoeFin provider ${enabledProviders[index].name} failed:`, message);
        }
      });
    }

    const normalizedFresh = discoveredRaw
      .map((listing) => normalizeDiscoveredListing(listing, knownBrands))
      .filter((product): product is NormalizedShoeProduct => product !== null);
    // A temporary provider outage never removes previously discovered catalogue products.
    const priorResults = queryHit && queryHit.expiresAt > Date.now() ? queryHit.items : [];
    const merged = deduplicateAndGroupOffers([...cachedCatalog, ...priorResults, ...normalizedFresh]);
    const matching = merged.filter((product) => matchesQuery(product, query));
    this.queryCache.set(cacheKey, { expiresAt: Date.now() + this.cacheTtlMs, items: matching });
    const start = (page - 1) * pageSize;
    const hasMore = matching.length > start + pageSize;
    this.cache.set(`${cacheKey}::${page}::${pageSize}`, { expiresAt: Date.now() + this.cacheTtlMs, items: matching, hasMore });
    return {
      products: matching.slice(start, start + pageSize),
      fromCache: false,
      total: matching.length,
      page,
      pageSize,
      hasMore,
    };
  }
}
