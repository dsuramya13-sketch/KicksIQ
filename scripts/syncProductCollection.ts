import fs from "node:fs/promises";
import path from "node:path";
import { NormalizedShoeProduct } from "./productNormalizer";
import { deduplicateAndGroupOffers } from "./productDeduplication";
import { verifyProductImageAndLink } from "./productVerification";
import { syncBrandDirectory, BrandDirectoryEntry } from "./brandDiscoveryService";
import { ShoeSearchService } from "./shoeSearchService";

const ROOT = process.cwd();
const CATALOG_PATH = path.join(ROOT, "catalog.json");
const BRANDS_PATH = path.join(ROOT, "brands.json");
const SYNC_STATE_PATH = path.join(ROOT, "sync-state.json");

const DISCOVERY_QUERIES = [
  "running shoes India",
  "casual sneakers India",
  "walking shoes India",
  "chunky streetwear sneakers India",
  "Indian footwear brands sneakers",
];

export async function syncProductCollection(): Promise<void> {
  const startedAt = new Date().toISOString();

  const parsedCatalog: unknown = JSON.parse(await fs.readFile(CATALOG_PATH, "utf-8"));
  const parsedBrands: unknown = JSON.parse(await fs.readFile(BRANDS_PATH, "utf-8"));
  const existingCatalog: NormalizedShoeProduct[] = Array.isArray(parsedCatalog) ? parsedCatalog : [];
  const existingBrands: BrandDirectoryEntry[] = Array.isArray(parsedBrands) ? parsedBrands : [];

  const knownBrandNames = existingBrands
    .filter((brand) => brand && typeof brand.brand_name === "string")
    .map((brand) => brand.brand_name);
  const searchService = new ShoeSearchService();

  let workingCatalog = [...existingCatalog];

  // 1. Discover new products across configured Google Shopping & official storefront providers
  for (const q of DISCOVERY_QUERIES) {
    let page = 1;
    while (true) {
      const res = await searchService.discover({ keywords: q, page, pageSize: 100 }, workingCatalog, knownBrandNames);
      workingCatalog = deduplicateAndGroupOffers([...workingCatalog, ...res.products]);
      if (!res.hasMore) break;
      page += 1;
    }
  }

  // 2. Deduplicate and group multi-retailer offers under single canonical products
  workingCatalog = deduplicateAndGroupOffers(workingCatalog);

  // 3. Verify images & product URLs without deleting valid existing products on temporary retailer failure
  let verifiedCount = 0;
  let pendingCount = 0;
  let brokenCount = 0;
  let outOfStockCount = 0;

  const verificationBatchSize = 10;
  for (let index = 0; index < workingCatalog.length; index += verificationBatchSize) {
    const batch = workingCatalog.slice(index, index + verificationBatchSize);
    await Promise.all(batch.map(async (product) => {
      if (product.availability_status === "DISCONTINUED") return;
      const check = await verifyProductImageAndLink(product, knownBrandNames);
      if (check.valid) {
        product.availability_status = "VERIFIED";
        product.last_verified_at = new Date().toISOString();
        verifiedCount++;
      } else if (check.status === "BROKEN_LINK") {
        product.availability_status = "BROKEN_LINK";
        brokenCount++;
      } else {
        // A failed verification must not be interpreted as out of stock.
        // The UI only renders verified images; pending records remain discoverable.
        product.availability_status = "PENDING_VERIFICATION";
        pendingCount++;
      }

      const offers = Array.isArray(product.offers) ? product.offers : [];
      const explicitlyUnavailable = offers.length > 0 && offers.every((offer) => offer.in_stock === false);
      if (explicitlyUnavailable && product.availability_status !== "BROKEN_LINK") {
        product.availability_status = "OUT_OF_STOCK";
        outOfStockCount++;
      }
    }));
  }

  // 4. Dynamically update brand directory (auto-adds new discovered brands & updates price ranges)
  const updatedBrands = syncBrandDirectory(existingBrands, workingCatalog);

  const completedAt = new Date().toISOString();
  const syncState = {
    last_successful_sync: completedAt,
    started_at: startedAt,
    total_discovered_brands: updatedBrands.length,
    active_brands_with_products: updatedBrands.filter((b) => b.product_count > 0).length,
    total_discovered_products: workingCatalog.length,
    verified_products: verifiedCount,
    pending_verification: pendingCount,
    broken_product_links: brokenCount,
    out_of_stock_products: outOfStockCount,
    search_api_usage: searchService.metrics.apiCalls,
    failed_provider_requests: searchService.metrics.failedRequests,
  };

  await fs.writeFile(CATALOG_PATH, JSON.stringify(workingCatalog, null, 2) + "\n", "utf-8");
  await fs.writeFile(BRANDS_PATH, JSON.stringify(updatedBrands, null, 2) + "\n", "utf-8");
  await fs.writeFile(SYNC_STATE_PATH, JSON.stringify(syncState, null, 2) + "\n", "utf-8");

  console.log(
    `SH0EFIN Sync Complete: ${workingCatalog.length} products (${verifiedCount} verified, ${pendingCount} pending), ${updatedBrands.length} brands.`
  );
}

syncProductCollection().catch((err) => {
  console.error("SH0EFIN sync failed:", err);
  process.exitCode = 1;
});

