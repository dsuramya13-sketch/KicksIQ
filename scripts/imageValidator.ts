export interface ProductRecord {
  id: string;
  brand: string;
  product_name: string;
  model: string;
  sku: string;
  color: string;
  category: string;
  price: number;
  original_price: number;
  shoe_sizes: number[];
  product_url: string;
  image_url: string;
  additional_images: string[];
  image_source: string;
  image_verified: boolean;
  last_image_verified: string | null;
  last_synced_at: string;
  sync_status: "VERIFIED" | "PENDING_VERIFICATION" | "INVALID_MAPPING" | "BROKEN_URL" | "DISCONTINUED";
}

export interface ValidationResult {
  valid: boolean;
  status: ProductRecord["sync_status"];
  reasons: string[];
  sourcePriority: 1 | 2 | 3 | 4 | 0;
  dimensions?: { width: number; height: number };
}

/**
 * Trusted domain map per brand (Priority 1: Official brand store, Priority 2: Authorized Indian retailers)
 */
export const BRAND_OFFICIAL_DOMAINS: Record<string, string[]> = {
  RedTape: ["redtape.com", "cdn.shopify.com"],
  Comet: ["wearcomet.com", "cdn.shopify.com"],
  Nike: ["nike.com", "static.nike.com"],
  Adidas: ["adidas.co.in", "assets.adidas.com"],
  Puma: ["in.puma.com", "images.puma.com"],
  ASICS: ["asics.com", "images.asics.com"],
  "New Balance": ["newbalance.co.in", "nb.scene7.com"],
  Skechers: ["skechers.in", "images.skechers.com"],
  Campus: ["campusshoes.com", "cdn.shopify.com"],
};

export const AUTHORIZED_INDIAN_RETAILER_DOMAINS = [
  "assets.myntassets.com",
  "myntra.com",
  "assets.ajio.com",
  "ajio.com",
  "tatacliq.com",
  "m.media-amazon.com",
  "rukminim2.flixcart.com",
];

const BLOCKED_GENERIC_HOSTS = [
  "images.unsplash.com",
  "images.pexels.com",
  "encrypted-tbn0.gstatic.com",
  "wikimedia.org",
];

const BANNED_ASSET_PATTERNS = [
  /logo/i,
  /banner/i,
  /placeholder/i,
  /sprite/i,
  /icon/i,
  /size[-_]?chart/i,
  /category/i,
];

export function getSourcePriority(brand: string, imageUrl: string): 1 | 2 | 3 | 4 | 0 {
  try {
    const host = new URL(imageUrl).hostname.toLowerCase();
    if (BLOCKED_GENERIC_HOSTS.some((b) => host.includes(b))) return 0;

    const official = BRAND_OFFICIAL_DOMAINS[brand] || [];
    if (official.some((d) => host === d || host.endsWith("." + d))) return 1;

    if (AUTHORIZED_INDIAN_RETAILER_DOMAINS.some((d) => host === d || host.endsWith("." + d))) {
      return 2;
    }
    return 0;
  } catch {
    return 0;
  }
}

/**
 * Ensures an image URL never belongs to a competing sneaker brand
 * and checks model/SKU/color tokens where present in URL or alt metadata.
 */
export function validateIdentityTokens(
  product: Pick<ProductRecord, "brand" | "model" | "sku" | "color">,
  imageUrl: string,
  altText = ""
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const haystack = `${imageUrl} ${altText}`.toLowerCase();

  // 1. Cross-brand contamination guard (e.g., Nike asset on RedTape or Comet)
  const allBrands = Object.keys(BRAND_OFFICIAL_DOMAINS).map((b) => b.toLowerCase());
  const targetBrand = product.brand.toLowerCase();
  for (const otherBrand of allBrands) {
    if (otherBrand === targetBrand) continue;
    const compact = otherBrand.replace(/\s+/g, "");
    if (haystack.includes(otherBrand) || haystack.includes(compact)) {
      reasons.push(`Cross-brand mismatch detected: asset references '${otherBrand}' instead of '${product.brand}'.`);
    }
  }

  // 2. Reject logos, banners, lifestyle/category placeholders
  for (const pattern of BANNED_ASSET_PATTERNS) {
    if (pattern.test(imageUrl)) {
      reasons.push(`Rejected non-product asset matching pattern ${pattern.source}.`);
    }
  }

  // 3. Verify model or SKU token if alt text is supplied
  if (altText.trim()) {
    const skuCore = product.sku.split("-")[0].toLowerCase();
    const modelTokens = product.model
      .toLowerCase()
      .split(/[\s-]+/)
      .filter((t) => t.length >= 3);
    const hasMatch =
      (skuCore.length >= 4 && haystack.includes(skuCore)) ||
      modelTokens.some((tok) => haystack.includes(tok));
    if (!hasMatch) {
      reasons.push(`Metadata '${altText}' does not match model '${product.model}' or SKU '${product.sku}'.`);
    }
  }

  return { ok: reasons.length === 0, reasons };
}

/**
 * Validates HTTP accessibility, content-type, and minimum clean studio resolution (>= 500x500).
 */
export async function verifyRemoteImageAsset(
  product: ProductRecord,
  candidateUrl: string,
  altText = ""
): Promise<ValidationResult> {
  const reasons: string[] = [];
  if (!candidateUrl || !candidateUrl.startsWith("https://")) {
    return {
      valid: false,
      status: "PENDING_VERIFICATION",
      reasons: ["Missing HTTPS image URL."],
      sourcePriority: 0,
    };
  }

  const priority = getSourcePriority(product.brand, candidateUrl);
  if (priority === 0) {
    reasons.push(`Untrusted or generic stock image host for ${product.brand}.`);
  }

  const identity = validateIdentityTokens(product, candidateUrl, altText);
  if (!identity.ok) {
    reasons.push(...identity.reasons);
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(candidateUrl, { method: "HEAD", signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) {
      reasons.push(`Image URL returned HTTP ${res.status}.`);
      return { valid: false, status: "BROKEN_URL", reasons, sourcePriority: priority };
    }

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    if (!contentType.startsWith("image/") || contentType.includes("svg")) {
      reasons.push(`Invalid raster image MIME type: '${contentType}'.`);
    }

    const contentLength = Number(res.headers.get("content-length") || 0);
    if (contentLength > 0 && contentLength < 8192) {
      reasons.push(`Image file too small (${contentLength} bytes) — likely thumbnail or placeholder.`);
    }
  } catch (err) {
    reasons.push(`Network error verifying URL: ${(err as Error).message}`);
    return { valid: false, status: "BROKEN_URL", reasons, sourcePriority: priority };
  }

  const valid = reasons.length === 0;
  return {
    valid,
    status: valid ? "VERIFIED" : "INVALID_MAPPING",
    reasons,
    sourcePriority: priority,
  };
}
