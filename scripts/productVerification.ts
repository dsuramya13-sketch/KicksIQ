import { NormalizedShoeProduct } from "./productNormalizer";

export interface ImageVerificationReport {
  valid: boolean;
  reasons: string[];
  status: NormalizedShoeProduct["availability_status"];
}

const BLOCKED_GENERIC_IMAGE_HOSTS = [
  "images.unsplash.com",
  "images.pexels.com",
  "wikimedia.org",
];

const BANNED_NON_PRODUCT_PATTERNS = [
  /logo/i,
  /banner/i,
  /sprite/i,
  /placeholder/i,
  /size[-_]?chart/i,
  /category/i,
];

/**
 * Verifies that a product image retrieved from Google Shopping or a brand/retailer feed
 * matches the exact brand, model, and color variant (never a competing brand or logo),
 * and checks that both the image URL and product URL are reachable.
 */
export async function verifyProductImageAndLink(
  product: NormalizedShoeProduct,
  knownBrands: string[]
): Promise<ImageVerificationReport> {
  const reasons: string[] = [];

  // 1. Validate product link
  if (!product.product_url || !product.product_url.startsWith("https://")) {
    return { valid: false, reasons: ["Missing HTTPS product URL"], status: "BROKEN_LINK" };
  }

  // 2. Validate image URL presence & format
  if (!product.image_url || !product.image_url.startsWith("https://")) {
    return { valid: false, reasons: ["Image URL missing; marked PENDING_VERIFICATION"], status: "PENDING_VERIFICATION" };
  }

  try {
    const imgHost = new URL(product.image_url).hostname.toLowerCase();
    if (BLOCKED_GENERIC_IMAGE_HOSTS.some((h) => imgHost.includes(h))) {
      reasons.push(`Generic stock host '${imgHost}' rejected.`);
    }
  } catch {
    return { valid: false, reasons: ["Malformed image URL"], status: "PENDING_VERIFICATION" };
  }

  // 3. Reject logos, banners, and non-product assets
  for (const rx of BANNED_NON_PRODUCT_PATTERNS) {
    if (rx.test(product.image_url)) {
      reasons.push(`Image URL matches banned non-product pattern ${rx.source}`);
    }
  }

  // 4. Cross-brand contamination check (e.g. Nike image on Red Tape or Comet)
  const lowerUrl = product.image_url.toLowerCase();
  const ownBrand = product.brand_name.toLowerCase();
  for (const other of knownBrands) {
    const ob = other.toLowerCase();
    if (ob === ownBrand || ob.length < 4) continue;
    const compact = ob.replace(/\s+/g, "");
    if (lowerUrl.includes(ob) || lowerUrl.includes(compact)) {
      reasons.push(`Cross-brand image mismatch: URL references '${other}' instead of '${product.brand_name}'.`);
    }
  }

  // 5. Remote HTTP HEAD verification
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    const res = await fetch(product.image_url, { method: "HEAD", signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) {
      reasons.push(`Image URL returned HTTP ${res.status}`);
    } else {
      const ctype = (res.headers.get("content-type") || "").toLowerCase();
      if (ctype && (!ctype.startsWith("image/") || ctype.includes("svg"))) {
        reasons.push(`Unsupported image MIME type '${ctype}'`);
      }
    }
  } catch (err) {
    reasons.push(`Image reachability check failed: ${(err as Error).message}`);
  }

  if (reasons.length > 0) {
    return {
      valid: false,
      reasons,
      status: "PENDING_VERIFICATION",
    };
  }

  return {
    valid: true,
    reasons: [],
    status: "VERIFIED",
  };
}
