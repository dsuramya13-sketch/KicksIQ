import { NormalizedShoeProduct, RetailerOffer } from "./productNormalizer";

/**
 * Generates a canonical fingerprint for a shoe model + color variant
 * so identical shoes across Myntra, Amazon India, Flipkart, Ajio, Tata CLiQ,
 * Nykaa Fashion, and official brand stores merge under one product with multiple buying options.
 */
export function getCanonicalShoeKey(product: Pick<NormalizedShoeProduct, "brand_name" | "model" | "sku" | "color">): string {
  const brand = product.brand_name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const model = product.model.toLowerCase().replace(/[^a-z0-9]/g, "");
  const color = product.color.toLowerCase().replace(/[^a-z0-9]/g, "");
  return `${brand}::${model}::${color}`;
}

export function deduplicateAndGroupOffers(items: NormalizedShoeProduct[]): NormalizedShoeProduct[] {
  const grouped = new Map<string, NormalizedShoeProduct>();

  for (const item of items) {
    const key = getCanonicalShoeKey(item);
    const existing = grouped.get(key);

    if (!existing) {
      grouped.set(key, {
        ...item,
        offers: [...item.offers].sort((a, b) => a.price - b.price),
      });
      continue;
    }

    // Merge retailer offers without duplicating the same retailer URL
    const offerMap = new Map<string, RetailerOffer>();
    for (const off of [...existing.offers, ...item.offers]) {
      const offerKey = `${off.retailer.toLowerCase()}::${off.url}`;
      const prev = offerMap.get(offerKey);
      if (!prev || off.price < prev.price) {
        offerMap.set(offerKey, off);
      }
    }

    const sortedOffers = Array.from(offerMap.values()).sort((a, b) => a.price - b.price);
    const bestOffer = sortedOffers.find((o) => o.in_stock) || sortedOffers[0];

    // Merge available sizes across retailers
    const mergedSizes = Array.from(
      new Set([...existing.sizes_available, ...item.sizes_available])
    ).sort((a, b) => a - b);

    // Keep verified image over empty/unverified image
    const bestImage =
      existing.availability_status === "VERIFIED" && existing.image_url
        ? existing.image_url
        : item.image_url || existing.image_url;

    const mergedAdditional = Array.from(
      new Set([...existing.additional_images, ...item.additional_images])
    ).filter((u) => u && u !== bestImage);

    grouped.set(key, {
      ...existing,
      price: bestOffer ? bestOffer.price : Math.min(existing.price, item.price),
      original_price: Math.max(existing.original_price, item.original_price),
      product_url: bestOffer ? bestOffer.url : existing.product_url,
      retailer: bestOffer ? bestOffer.retailer : existing.retailer,
      seller: bestOffer?.seller || existing.seller,
      sizes_available: mergedSizes,
      image_url: bestImage,
      additional_images: mergedAdditional,
      availability_status:
        existing.availability_status === "VERIFIED" || item.availability_status === "VERIFIED"
          ? "VERIFIED"
          : existing.availability_status,
      offers: sortedOffers,
    });
  }

  return Array.from(grouped.values());
}
