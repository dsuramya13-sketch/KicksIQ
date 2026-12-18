import fs from "node:fs/promises";
import path from "node:path";
import {
  ProductRecord,
  verifyRemoteImageAsset,
  getSourcePriority,
} from "./imageValidator";

const ROOT = process.cwd();
const DB_PATH = path.join(ROOT, "products.json");
const REPORT_PATH = path.join(ROOT, "sync-report.json");
const AUDIT_MD_PATH = path.join(ROOT, "audit-report.md");
const ERROR_LOG_PATH = path.join(ROOT, "sync-errors.log");

interface SyncErrorEntry {
  timestamp: string;
  product_id: string;
  brand: string;
  model: string;
  sku: string;
  attempted_url: string;
  reasons: string[];
}

interface ProductAuditRow {
  product_id: string;
  product: string;
  brand: string;
  sku: string;
  color: string;
  current_image: string;
  verification_status: ProductRecord["sync_status"];
  action: "Keep" | "Replace" | "Approve_Pending";
  notes: string;
}

/**
 * Fetches official product JSON when the brand uses a public Shopify product endpoint
 * (e.g., RedTape, Comet, Campus) without scraping restricted HTML pages.
 */
async function fetchOfficialFeedCandidate(
  product: ProductRecord
): Promise<{ imageUrl: string; altText: string; price?: number; available?: boolean } | null> {
  if (!product.product_url) return null;

  try {
    const urlObj = new URL(product.product_url);
    // Official Shopify product pages expose /products/<handle>.json
    if (urlObj.pathname.includes("/products/")) {
      const jsonEndpoint = `${urlObj.origin}${urlObj.pathname.replace(/\/$/, "")}.json`;
      const res = await fetch(jsonEndpoint, {
        headers: { "User-Agent": "KicksIQ-CatalogSync/1.0" },
      });
      if (res.ok) {
        const data = (await res.json()) as {
          product?: {
            title?: string;
            images?: Array<{ src?: string; alt?: string }>;
            variants?: Array<{ sku?: string; price?: string; available?: boolean }>;
          };
        };
        const p = data.product;
        if (p?.images?.length) {
          const primary = p.images[0];
          const matchedVariant = p.variants?.find(
            (v) => v.sku && v.sku.toLowerCase().includes(product.sku.split("-")[0].toLowerCase())
          );
          return {
            imageUrl: primary.src || "",
            altText: primary.alt || p.title || `${product.brand} ${product.model}`,
            price: matchedVariant?.price ? Math.round(Number(matchedVariant.price)) : undefined,
            available: matchedVariant?.available,
          };
        }
      }
    }
  } catch {
    // Fall through cleanly if official JSON feed is unavailable
  }

  return null;
}

/**
 * Prevents duplicate products by SKU and normalized brand+model+color key.
 */
function deduplicateProducts(products: ProductRecord[]): ProductRecord[] {
  const seen = new Set<string>();
  const unique: ProductRecord[] = [];
  for (const p of products) {
    const key = `${p.sku.toLowerCase()}::${p.brand.toLowerCase()}::${p.model.toLowerCase()}::${p.color.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(p);
    }
  }
  return unique;
}

export async function syncProductImages(): Promise<void> {
  const startedAt = new Date().toISOString();
  const raw = await fs.readFile(DB_PATH, "utf-8");
  const products = deduplicateProducts(JSON.parse(raw) as ProductRecord[]);

  const errors: SyncErrorEntry[] = [];
  const auditRows: ProductAuditRow[] = [];

  let verifiedCount = 0;
  let pendingCount = 0;
  let brokenOrInvalidCount = 0;
  let updatedCount = 0;

  for (const product of products) {
    const now = new Date().toISOString();
    let currentValidImage = product.image_verified ? product.image_url : "";

    // Step 1: Validate existing stored image first
    if (product.image_url) {
      const existingCheck = await verifyRemoteImageAsset(product, product.image_url, product.product_name);
      if (existingCheck.valid) {
        currentValidImage = product.image_url;
        product.image_verified = true;
        product.sync_status = "VERIFIED";
        product.last_image_verified = now;
      } else {
        // Reject mismatched/cross-brand image and log it
        errors.push({
          timestamp: now,
          product_id: product.id,
          brand: product.brand,
          model: product.model,
          sku: product.sku,
          attempted_url: product.image_url,
          reasons: existingCheck.reasons,
        });
        product.image_url = "";
        product.image_verified = false;
        product.sync_status = existingCheck.status;
      }
    }

    // Step 2: Attempt to retrieve verified official image from trusted product feed
    const candidate = await fetchOfficialFeedCandidate(product);
    if (candidate?.imageUrl) {
      const candidateCheck = await verifyRemoteImageAsset(product, candidate.imageUrl, candidate.altText);
      const currentPriority = currentValidImage ? getSourcePriority(product.brand, currentValidImage) : 99;

      if (candidateCheck.valid && candidateCheck.sourcePriority <= currentPriority) {
        product.image_url = candidate.imageUrl;
        product.image_source = `Official Feed (${new URL(candidate.imageUrl).hostname})`;
        product.image_verified = true;
        product.last_image_verified = now;
        product.sync_status = "VERIFIED";
        updatedCount++;
      } else if (!candidateCheck.valid) {
        errors.push({
          timestamp: now,
          product_id: product.id,
          brand: product.brand,
          model: product.model,
          sku: product.sku,
          attempted_url: candidate.imageUrl,
          reasons: candidateCheck.reasons,
        });
        // Preserve previous valid image if new candidate fails validation
        if (currentValidImage) {
          product.image_url = currentValidImage;
          product.image_verified = true;
          product.sync_status = "VERIFIED";
        }
      }

      if (typeof candidate.price === "number" && candidate.price > 0) {
        product.price = candidate.price;
      }
      if (candidate.available === false) {
        product.sync_status = "DISCONTINUED";
      }
    }

    // Step 3: If still unverified, mark PENDING_VERIFICATION (never fallback to another brand's image)
    if (!product.image_verified || !product.image_url) {
      if (product.sync_status !== "BROKEN_URL" && product.sync_status !== "DISCONTINUED") {
        product.sync_status = "PENDING_VERIFICATION";
      }
      pendingCount++;
    } else {
      verifiedCount++;
    }

    if (product.sync_status === "BROKEN_URL" || product.sync_status === "INVALID_MAPPING") {
      brokenOrInvalidCount++;
    }

    product.last_synced_at = now;

    auditRows.push({
      product_id: product.id,
      product: product.model,
      brand: product.brand,
      sku: product.sku,
      color: product.color,
      current_image: product.image_url || "None (Purged mismatched image; awaiting official asset)",
      verification_status: product.image_verified ? "VERIFIED" : "PENDING_VERIFICATION",
      action: product.image_verified ? "Keep" : "Replace",
      notes: product.image_verified
        ? `Verified from ${product.image_source}`
        : `Locked to ${product.brand} ${product.sku}; awaiting official asset approval`,
    });
  }

  // Persist updated products database
  await fs.writeFile(DB_PATH, JSON.stringify(products, null, 2) + "\n", "utf-8");

  // Persist error log
  if (errors.length > 0) {
    const logLines = errors
      .map(
        (e) =>
          `[${e.timestamp}] ${e.product_id} (${e.brand} ${e.model} / ${e.sku}) -> ${e.attempted_url} | Reasons: ${e.reasons.join("; ")}`
      )
      .join("\n");
    await fs.writeFile(ERROR_LOG_PATH, logLines + "\n", "utf-8");
  }

  // Generate structured JSON sync report
  const report = {
    started_at: startedAt,
    completed_at: new Date().toISOString(),
    summary: {
      total_products: products.length,
      verified_images: verifiedCount,
      pending_verification: pendingCount,
      broken_or_invalid: brokenOrInvalidCount,
      updated_in_this_run: updatedCount,
      failed_attempts: errors.length,
    },
    audit: auditRows,
    errors,
  };
  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2) + "\n", "utf-8");

  // Generate Markdown Quality Audit Table
  const mdLines = [
    "# KicksIQ Product Image Quality Audit Report",
    "",
    `Generated: ${report.completed_at}`,
    "",
    "| Product | Brand | SKU | Color | Current Image | Verification Status | Action |",
    "| :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
    ...auditRows.map(
      (r) =>
        `| ${r.product} | ${r.brand} | ${r.sku} | ${r.color} | ${r.current_image} | ${r.verification_status === "VERIFIED" ? "Verified" : "Pending Verification"} | ${r.action} |`
    ),
  ];
  await fs.writeFile(AUDIT_MD_PATH, mdLines.join("\n") + "\n", "utf-8");

  console.log(`KicksIQ Sync Complete: ${verifiedCount}/${products.length} verified, ${pendingCount} pending, ${errors.length} logged errors.`);
}

syncProductImages().catch((err) => {
  console.error("Sync failed:", err);
  process.exit(1);
});
