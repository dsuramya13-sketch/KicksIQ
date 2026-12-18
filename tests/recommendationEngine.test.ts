import test from "node:test";
import assert from "node:assert/strict";
import { normalizeUkSize } from "../scripts/productNormalizer";
import { rankDynamicRecommendations, UserShoeProfile } from "../scripts/recommendationEngine";
import { NormalizedShoeProduct } from "../scripts/productNormalizer";

const profile: UserShoeProfile = {
  heightCm: 175,
  weightKg: 72,
  ukSize: 8,
  footWidth: "Regular",
  preferredFit: "Regular",
  budgetMin: 0,
  budgetMax: 10000,
  purposes: ["Running"],
  styles: ["Sporty"],
};

function product(sizes: number[]): NormalizedShoeProduct {
  return {
    id: "test-shoe", brand_id: "brd-test", brand_name: "Test", product_name: "Test Running Shoe",
    model: "Running Shoe", sku: "TEST-001", color: "Black", category: "Running Shoes",
    price: 3000, original_price: 4000, currency: "INR", sizes_available: sizes,
    width: ["Regular"], purpose: ["Running"], style: ["Sporty"], cushioning: "EVA Foam",
    support: "Neutral", weight: "280g", specifications: {}, image_url: "", additional_images: [],
    product_url: "https://example.com/shoe", retailer: "Example", seller: "Example", source: "test",
    last_verified_at: null, availability_status: "PENDING_VERIFICATION", offers: [],
  };
}

test("normalizes UK, India, EU and US sizes consistently", () => {
  assert.equal(normalizeUkSize("UK 8"), 8);
  assert.equal(normalizeUkSize("8 UK"), 8);
  assert.equal(normalizeUkSize("IND 8"), 8);
  assert.equal(normalizeUkSize("EU 42"), 8);
  assert.equal(normalizeUkSize("US 9"), 8);
  assert.equal(normalizeUkSize("unknown"), null);
});

test("keeps exact-size products in the exact match group", () => {
  const result = rankDynamicRecommendations([product([7, 8, 9])], profile);
  assert.equal(result.exactMatches.length, 1);
  assert.equal(result.nearbySizeAlternatives.length, 0);
  assert.equal(result.sizeUnverified.length, 0);
});

test("does not treat nearby sizes as exact matches", () => {
  const result = rankDynamicRecommendations([product([7, 9])], profile);
  assert.equal(result.exactMatches.length, 0);
  assert.equal(result.nearbySizeAlternatives.length, 1);
});

test("keeps products with unknown size data in a separate unverified group", () => {
  const result = rankDynamicRecommendations([product([])], profile);
  assert.equal(result.exactMatches.length, 0);
  assert.equal(result.nearbySizeAlternatives.length, 0);
  assert.equal(result.sizeUnverified.length, 1);
  assert.equal(result.sizeUnverified[0].sizeUnverified, true);
});

test("does not invent sizes when a discovered listing has no size data", async () => {
  const { normalizeDiscoveredListing } = await import("../scripts/productNormalizer");
  const normalized = normalizeDiscoveredListing({
    title: "Test Running Shoe Black",
    brand: "Test",
    price: 3000,
    product_url: "https://example.com/test-running-shoe",
    retailer: "Test Official",
    source: "Official Feed (https://example.com)",
  }, ["Test"]);
  assert.ok(normalized);
  assert.deepEqual(normalized.sizes_available, []);
  assert.equal(normalized.sizes_verified, false);
});

test("live search merges provider pages without a fixed 16-item cap", async () => {
  const { ShoeSearchService } = await import("../scripts/shoeSearchService");
  const listing = (name: string) => ({
    title: `Test Running Shoe ${name}`,
    brand: "Test",
    model: `Running Shoe ${name}`,
    price: 2500,
    product_url: `https://example.com/${name.toLowerCase()}`,
    retailer: "Test Store",
    source: "Test provider",
    in_stock: true,
  });
  const provider = {
    name: "Pagination Test Provider",
    enabled: true,
    async search(_query: string, page = 1) {
      if (page === 1) return [listing("One"), listing("Two")];
      if (page === 2) return [listing("Three")];
      return [];
    },
  };
  const service = new ShoeSearchService([provider]);
  const first = await service.discover({ keywords: "running", page: 1, pageSize: 1 }, [], ["Test"]);
  const second = await service.discover({ keywords: "running", page: 2, pageSize: 1 }, [], ["Test"]);
  const third = await service.discover({ keywords: "running", page: 3, pageSize: 1 }, [], ["Test"]);
  assert.equal(first.products.length, 1);
  assert.equal(first.hasMore, true);
  assert.equal(second.products[0]?.model, "Running Shoe Two");
  assert.equal(second.hasMore, true);
  assert.equal(third.products[0]?.model, "Running Shoe Three");
  assert.equal(third.hasMore, false);
});
