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
 * Performs conservative product metadata, brand-host, cross-brand, asset-type and
 * reachability checks. Shopify variant-specific image IDs are selected by the feed
 * adapter when the source provides them; unverifiable images remain hidden in the UI.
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

  // 2. Confirm the product URL is plausibly reachable. Some retailers block HEAD;
  // only definitive 404/410 responses are treated as broken links.
  try {
    const linkController = new AbortController();
    const linkTimer = setTimeout(() => linkController.abort(), 7000);
    try {
      const linkResponse = await fetch(product.product_url, { method: "HEAD", signal: linkController.signal });
      if (linkResponse.status === 404 || linkResponse.status === 410) {
        return { valid: false, reasons: [`Product page returned HTTP ${linkResponse.status}`], status: "BROKEN_LINK" };
      }
    } finally {
      clearTimeout(linkTimer);
    }
  } catch (error) {
    // Network errors/timeouts are temporary and must not delete a known product.
    console.warn(`Temporary product-link verification failure for ${product.product_url}:`, error);
  }

  // Product title, normalized brand and model must agree before trusting its image.
  const title = String(product.product_name || "").toLowerCase();
  const ownBrand = String(product.brand_name || "").toLowerCase();
  const compactBrand = String(product.brand_name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const model = String(product.model || "").trim().toLowerCase();
  const sku = String(product.sku || "").trim().toLowerCase();
  let productHost = "";
  try { productHost = new URL(product.product_url).hostname.toLowerCase().replace(/[^a-z0-9]/g, ""); } catch { /* URL format was checked above. */ }
  const brandAppearsInTitle = ownBrand.length > 0 && title.includes(ownBrand);
  const brandAppearsInOfficialHost = compactBrand.length > 2 && productHost.includes(compactBrand);
  if (!brandAppearsInTitle && !brandAppearsInOfficialHost) {
    reasons.push(`Product title/source does not confirm the brand '${product.brand_name}'.`);
  }
  if (model.length > 2 && !title.includes(model) && !sku.includes(model)) {
    reasons.push(`Normalized model '${product.model}' does not match the product title.`);
  }

  // 3. Validate image URL presence & format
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

  // If the image URL exposes a colour token, it must agree with the selected variant.
  const selectedColor = String(product.color || "").toLowerCase();
  let imageDescriptor = product.image_url.toLowerCase();
  try { imageDescriptor = decodeURIComponent(imageDescriptor); } catch (error) {
    console.warn(`Could not decode product image URL for colour check: ${product.image_url}`, error);
  }
  const colorTokens = ["black", "white", "grey", "gray", "blue", "navy", "red", "green", "olive", "brown", "tan", "beige", "cream", "orange", "yellow", "pink", "purple"];
  const colorsInImage = colorTokens.filter((color) => new RegExp(`\\b${color}\\b`, "i").test(imageDescriptor));
  const normalizedSelectedColor = selectedColor === "gray" ? "grey" : selectedColor;
  if (colorsInImage.length > 0 && !colorsInImage.some((color) => (color === "gray" ? "grey" : color) === normalizedSelectedColor)) {
    reasons.push(`Image URL colour (${colorsInImage.join(", ")}) does not match the ${product.color} variant.`);
  }

  // 4. Reject logos, banners, and non-product assets
  for (const rx of BANNED_NON_PRODUCT_PATTERNS) {
    if (rx.test(product.image_url)) {
      reasons.push(`Image URL matches banned non-product pattern ${rx.source}`);
    }
  }

  // 5. Cross-brand contamination check (e.g. Nike image on Red Tape or Comet)
  const lowerUrl = product.image_url.toLowerCase();
  for (const other of knownBrands) {
    if (!other) continue;
    const ob = other.toLowerCase();
    if (ob === ownBrand || ob.length < 4) continue;
    const compact = ob.replace(/\s+/g, "");
    if (lowerUrl.includes(ob) || lowerUrl.includes(compact)) {
      reasons.push(`Cross-brand image mismatch: URL references '${other}' instead of '${product.brand_name}'.`);
    }
  }

  // 6. Remote HTTP HEAD verification
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const response = await fetch(product.image_url, { method: "HEAD", signal: controller.signal });
      if (!response.ok) reasons.push(`Image URL returned HTTP ${response.status}`);
      else {
        const contentType = (response.headers.get("content-type") || "").toLowerCase();
        if (contentType && (!contentType.startsWith("image/") || contentType.includes("svg"))) {
          reasons.push(`Unsupported image MIME type '${contentType}'`);
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    reasons.push(`Image reachability check failed: ${error instanceof Error ? error.message : String(error)}`);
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

