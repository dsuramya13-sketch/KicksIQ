import { NormalizedShoeProduct, toBrandId } from "./productNormalizer";

export interface BrandDirectoryEntry {
  brand_id: string;
  brand_name: string;
  category: "International Sports & Performance" | "Indian Footwear" | "Lifestyle & Fashion" | "Discovered Brand";
  logo_url: string;
  approved: boolean;
  discovered_from: string;
  product_count: number;
  min_price_inr: number | null;
  max_price_inr: number | null;
  last_seen_at: string;
}

/**
 * Dynamically updates the database-driven brand directory whenever new shoes
 * are discovered in search results or catalog syncs—requiring zero code changes.
 */
export function syncBrandDirectory(
  existingBrands: BrandDirectoryEntry[],
  products: NormalizedShoeProduct[]
): BrandDirectoryEntry[] {
  const now = new Date().toISOString();
  const map = new Map<string, BrandDirectoryEntry>();

  for (const b of existingBrands) {
    map.set(b.brand_id, {
      ...b,
      product_count: 0,
      min_price_inr: null,
      max_price_inr: null,
    });
  }

  for (const p of products) {
    if (["DISCONTINUED", "OUT_OF_STOCK", "BROKEN_LINK"].includes(p.availability_status)) continue;
    const brandId = p.brand_id || toBrandId(p.brand_name);
    let entry = map.get(brandId);

    if (!entry) {
      // Automatically register newly discovered brand
      entry = {
        brand_id: brandId,
        brand_name: p.brand_name,
        category: "Discovered Brand",
        logo_url: "",
        approved: true,
        discovered_from: p.source || p.retailer,
        product_count: 0,
        min_price_inr: null,
        max_price_inr: null,
        last_seen_at: now,
      };
      map.set(brandId, entry);
    }

    entry.product_count += 1;
    entry.last_seen_at = now;
    entry.min_price_inr = entry.min_price_inr === null ? p.price : Math.min(entry.min_price_inr, p.price);
    entry.max_price_inr = entry.max_price_inr === null ? p.price : Math.max(entry.max_price_inr, p.price);
  }

  return Array.from(map.values()).sort((a, b) => a.brand_name.localeCompare(b.brand_name));
}

