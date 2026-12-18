import { NormalizedShoeProduct, RetailerOffer } from "./productNormalizer";

/**
 * Generates a canonical fingerprint for a shoe model + color variant
 * so identical shoes across Myntra, Amazon India, Flipkart, Ajio, Tata CLiQ,
 * Nykaa Fashion, and official brand stores merge under one product with multiple buying options.
 */
export function getCanonicalShoeKey(product: Pick<NormalizedShoeProduct, "brand_name" | "model" | "product_name" | "sku" | "color">): string {
  const brand = String(product.brand_name || "unknown").toLowerCase().replace(/[^a-z0-9]/g, "");
  const model = String(product.model || product.product_name || "unknown").toLowerCase().replace(/[^a-z0-9]/g, "");
  const color = String(product.color || "standard").toLowerCase().replace(/[^a-z0-9]/g, "");
  return `${brand}::${model}::${color}`;
}

export function deduplicateAndGroupOffers(items: NormalizedShoeProduct[]): NormalizedShoeProduct[] {
  const grouped = new Map<string, NormalizedShoeProduct>();

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const key = getCanonicalShoeKey(item);
    const existing = grouped.get(key);

    if (!existing) {
      grouped.set(key, {
        ...item,
        offers: [...(Array.isArray(item.offers) ? item.offers : [])].sort((a, b) => a.price - b.price),
        sizes_available: Array.isArray(item.sizes_available) ? item.sizes_available : [],
        additional_images: Array.isArray(item.additional_images) ? item.additional_images : [],
      });
      continue;
    }

    // Merge retailer offers without duplicating the same retailer URL
    const offerMap = new Map<string, RetailerOffer>();
    for (const off of [...(existing.offers || []), ...(item.offers || [])]) {
      if (!off || !off.retailer || !off.url || !Number.isFinite(Number(off.price))) continue;
      const offerKey = `${String(off.retailer).toLowerCase()}::${off.url}`;
      const prev = offerMap.get(offerKey);
      if (!prev || off.price < prev.price) {
        offerMap.set(offerKey, off);
      }
    }

    const sortedOffers = Array.from(offerMap.values()).sort((a, b) => a.price - b.price);
    const bestOffer = sortedOffers.find((o) => o.in_stock) || sortedOffers[0];

    // Merge available sizes across retailers
    const mergedSizes = Array.from(
      new Set([...(existing.sizes_available || []), ...(item.sizes_available || [])])
    ).sort((a, b) => a - b);

    // Keep verified image over empty/unverified image
    const bestImage =
      existing.availability_status === "VERIFIED" && existing.image_url
        ? existing.image_url
        : (item.availability_status === "VERIFIED" && item.image_url ? item.image_url : existing.image_url);

    const mergedAdditional = Array.from(
      new Set([...(existing.additional_images || []), ...(item.additional_images || [])])
    ).filter((u) => u && u !== bestImage);

    grouped.set(key, {
      ...existing,
      price: bestOffer ? bestOffer.price : Math.min(existing.price, item.price),
      original_price: Math.max(Number(existing.original_price) || Number(existing.price) || 0, Number(item.original_price) || Number(item.price) || 0),
      product_url: bestOffer ? bestOffer.url : existing.product_url,
      retailer: bestOffer ? bestOffer.retailer : existing.retailer,
      seller: bestOffer?.seller || existing.seller,
      sizes_available: mergedSizes,
      image_url: bestImage,
      additional_images: mergedAdditional,
      sizes_verified: Boolean(existing.sizes_verified || item.sizes_verified || mergedSizes.length > 0),
      availability_status:
        existing.availability_status === "VERIFIED" || item.availability_status === "VERIFIED"
          ? "VERIFIED"
          : (existing.availability_status || item.availability_status || "PENDING_VERIFICATION"),
      offers: sortedOffers,
    });
  }

  return Array.from(grouped.values());
}

