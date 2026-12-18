import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { ShoeSearchService } from "../scripts/shoeSearchService";
import { NormalizedShoeProduct } from "../scripts/productNormalizer";
import { BrandDirectoryEntry } from "../scripts/brandDiscoveryService";
import { verifyProductImageAndLink } from "../scripts/productVerification";

const searchService = new ShoeSearchService();

function numberParam(value: string | null): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (req.method !== "GET") {
    res.statusCode = 405;
    res.setHeader("Allow", "GET, OPTIONS");
    res.end(JSON.stringify({ error: "Method not allowed", products: [] }));
    return;
  }

  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const keywords = (url.searchParams.get("q") || "").trim();
    if (keywords.length > 200) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "Search query is too long.", products: [] }));
      return;
    }
    const query = {
      keywords,
      brand: url.searchParams.get("brand") || undefined,
      ukSize: numberParam(url.searchParams.get("ukSize")),
      maxPrice: numberParam(url.searchParams.get("maxPrice")),
      minPrice: numberParam(url.searchParams.get("minPrice")),
      category: url.searchParams.get("category") || undefined,
      purpose: url.searchParams.get("purpose") || undefined,
      style: url.searchParams.get("style") || undefined,
      color: url.searchParams.get("color") || undefined,
      page: numberParam(url.searchParams.get("page")) || 1,
      pageSize: Math.min(24, numberParam(url.searchParams.get("pageSize")) || 24),
    };

    const root = process.cwd();
    const [catalogRaw, brandsRaw] = await Promise.all([
      fs.readFile(path.join(root, "catalog.json"), "utf-8").catch((error) => {
        console.error("ShoeFin catalog read failed:", error);
        return "[]";
      }),
      fs.readFile(path.join(root, "brands.json"), "utf-8").catch((error) => {
        console.error("ShoeFin brand directory read failed:", error);
        return "[]";
      }),
    ]);
    const parsedCatalog: unknown = JSON.parse(catalogRaw);
    const parsedBrands: unknown = JSON.parse(brandsRaw);
    const cachedCatalog = Array.isArray(parsedCatalog) ? parsedCatalog as NormalizedShoeProduct[] : [];
    const knownBrands = Array.isArray(parsedBrands)
      ? (parsedBrands as BrandDirectoryEntry[]).filter((brand) => brand && typeof brand.brand_name === "string").map((brand) => brand.brand_name)
      : [];

    const result = await searchService.discover(query, cachedCatalog, knownBrands);

    // Verify newly discovered images before exposing them to the browser.
    // Bounded concurrency keeps the live endpoint within its execution budget.
    for (let index = 0; index < result.products.length; index += 12) {
      const batch = result.products.slice(index, index + 12);
      await Promise.all(batch.map(async (product) => {
        if (product.availability_status === "VERIFIED" && product.image_url) return;
        if (product.availability_status === "OUT_OF_STOCK" || product.availability_status === "DISCONTINUED") return;
        const verification = await verifyProductImageAndLink(product, knownBrands);
        product.availability_status = verification.valid
          ? "VERIFIED"
          : verification.status === "BROKEN_LINK" ? "BROKEN_LINK" : "PENDING_VERIFICATION";
        if (verification.valid) product.last_verified_at = new Date().toISOString();
      }));
    }

    res.statusCode = 200;
    res.end(JSON.stringify({
      query: query.keywords,
      fromCache: result.fromCache,
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
      hasMore: result.hasMore,
      products: result.products,
      metrics: searchService.metrics,
    }));
  } catch (error) {
    console.error("ShoeFin search endpoint failed:", error);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Shoe search is temporarily unavailable.", products: [] }));
  }
}
