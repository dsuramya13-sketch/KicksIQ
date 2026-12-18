export interface RetailerOffer {
  retailer: string;
  seller?: string;
  price: number;
  original_price?: number;
  url: string;
  in_stock: boolean;
}

export interface NormalizedShoeProduct {
  id: string;
  brand_id: string;
  brand_name: string;
  product_name: string;
  model: string;
  sku: string;
  color: string;
  category: string;
  price: number;
  original_price: number;
  currency: "INR";
  sizes_available: number[];
  sizes_verified?: boolean;
  width: string[];
  purpose: string[];
  style: string[];
  cushioning: string;
  support: string;
  weight: string;
  specifications: Record<string, string>;
  image_url: string;
  additional_images: string[];
  product_url: string;
  retailer: string;
  seller: string;
  source: string;
  last_verified_at: string | null;
  availability_status: "VERIFIED" | "PENDING_VERIFICATION" | "OUT_OF_STOCK" | "DISCONTINUED" | "BROKEN_LINK";
  offers: RetailerOffer[];
}

export interface RawDiscoveredListing {
  title: string;
  brand?: string;
  model?: string;
  sku?: string;
  color?: string;
  category?: string;
  price: number | string;
  original_price?: number | string;
  sizes?: Array<number | string | Record<string, unknown>>;
  width?: string[];
  purpose?: string[];
  style?: string[];
  cushioning?: string;
  support?: string;
  weight?: string;
  specifications?: Record<string, string>;
  image_url?: string;
  additional_images?: string[];
  product_url: string;
  retailer: string;
  seller?: string;
  source: string;
  in_stock?: boolean;
}

const KNOWN_COLORS = [
  "White", "Black", "Grey", "Gray", "Blue", "Navy", "Red", "Green", "Olive",
  "Brown", "Tan", "Beige", "Cream", "Orange", "Yellow", "Pink", "Purple", "Multi"
];

export function toBrandId(brandName: string): string {
  return (
    "brd-" +
    brandName
      .trim()
      .toLowerCase()
      .replace(/['’]/g, "")
      .replace(/&/g, "and")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
  );
}

export function parseInrPrice(raw: number | string | undefined): number {
  if (typeof raw === "number") return Number.isFinite(raw) ? Math.round(raw) : 0;
  if (!raw) return 0;
  const cleaned = String(raw).replace(/[^0-9.]/g, "");
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? Math.round(num) : 0;
}

export function normalizeUkSize(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "object") {
    const item = value as Record<string, unknown>;
    const direct = item.uk ?? item.UK ?? item.ind ?? item.india ?? item.IND ?? item.size ?? item.value;
    if (direct !== undefined) return normalizeUkSize(direct);
    const eu = Number(item.eu ?? item.EU);
    if (Number.isFinite(eu)) {
      const row = [{ uk: 5, eu: 38 }, { uk: 6, eu: 39.5 }, { uk: 7, eu: 41 }, { uk: 8, eu: 42 }, { uk: 9, eu: 43 }, { uk: 10, eu: 44.5 }, { uk: 11, eu: 46 }, { uk: 12, eu: 47 }]
        .find((entry) => Math.abs(entry.eu - eu) < 0.6);
      return row?.uk ?? null;
    }
    return null;
  }
  const text = String(value).trim();
  const suffix = text.match(/^(\d+(?:\.\d+)?)\s*(UK|IND(?:IA)?|EU|US)$/i);
  const normalizedText = suffix ? `${suffix[2]} ${suffix[1]}` : text;
  const explicit = normalizedText.match(/\b(UK|IND(?:IA)?|EU|US|SIZE)\s*[-:]?\s*(\d+(?:\.\d+)?)/i);
  if (explicit) {
    const system = explicit[1].toUpperCase();
    const number = Number(explicit[2]);
    if (system === "EU") {
      const row = [{ uk: 5, eu: 38 }, { uk: 6, eu: 39.5 }, { uk: 7, eu: 41 }, { uk: 8, eu: 42 }, { uk: 9, eu: 43 }, { uk: 10, eu: 44.5 }, { uk: 11, eu: 46 }, { uk: 12, eu: 47 }]
        .find((entry) => Math.abs(entry.eu - number) < 0.6);
      return row?.uk ?? null;
    }
    if (system === "US") {
      const row = [{ uk: 5, us: 6 }, { uk: 6, us: 7 }, { uk: 7, us: 8 }, { uk: 8, us: 9 }, { uk: 9, us: 10 }, { uk: 10, us: 11 }, { uk: 11, us: 12 }, { uk: 12, us: 13 }]
        .find((entry) => entry.us === number);
      return row?.uk ?? null;
    }
    return number >= 5 && number <= 12 ? number : null;
  }
  const number = Number(text);
  return Number.isFinite(number) && number >= 5 && number <= 12 ? number : null;
}

export function extractColorFromTitle(title: string, explicitColor?: string): string {
  if (explicitColor && explicitColor.trim()) return explicitColor.trim();
  const lower = title.toLowerCase();
  for (const c of KNOWN_COLORS) {
    if (new RegExp(`\\b${c.toLowerCase()}\\b`).test(lower)) {
      return c === "Gray" ? "Grey" : c;
    }
  }
  return "Standard";
}

export function extractModelFromTitle(title: string, brand: string): string {
  let cleaned = title.trim();
  const brandRx = new RegExp(`^${brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*`, "i");
  cleaned = cleaned.replace(brandRx, "").trim();
  cleaned = cleaned
    .replace(/\b(men'?s?|women'?s?|unisex|running|walking|casual|training|gym|shoes?|sneakers?|sports?|footwear)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || title.trim();
}

export function inferCategoryAndPurpose(title: string, rawCategory?: string): {
  category: string;
  purpose: string[];
  style: string[];
} {
  const blob = `${title} ${rawCategory || ""}`.toLowerCase();
  if (/\b(run|running|marathon|pegasus|nimbus|nitro|ultraboost|clifton|ghost|cloudmonster|downshifter|runfalcon)\b/.test(blob)) {
    return {
      category: rawCategory || "Running Shoes",
      purpose: ["Running", "Walking", "Gym", "Daily wear"],
      style: ["Running aesthetic", "Sporty"],
    };
  }
  if (/\b(gym|training|metcon|nano|crossfit|workout)\b/.test(blob)) {
    return {
      category: rawCategory || "Gym & Training",
      purpose: ["Gym", "Sports", "Daily wear"],
      style: ["Sporty"],
    };
  }
  if (/\b(walk|walking|gowalk|arch fit|slip-?on|lite ?ride)\b/.test(blob)) {
    return {
      category: rawCategory || "Walking Shoes",
      purpose: ["Walking", "Daily wear", "Travel"],
      style: ["Minimal", "Sporty"],
    };
  }
  if (/\b(chunky|platform|disruptor|9060|rs-x|aeon)\b/.test(blob)) {
    return {
      category: rawCategory || "Chunky Sneakers",
      purpose: ["Fashion", "Casual wear", "College", "Travel"],
      style: ["Chunky", "Streetwear"],
    };
  }
  if (/\b(samba|palermo|club c|stan smith|574|327|chuck|old skool|retro|court)\b/.test(blob)) {
    return {
      category: rawCategory || "Retro & Court Sneakers",
      purpose: ["Fashion", "Casual wear", "College", "Daily wear"],
      style: ["Retro", "Minimal", "Streetwear"],
    };
  }
  return {
    category: rawCategory || "Casual Sneakers",
    purpose: ["Daily wear", "Casual wear", "College"],
    style: ["Minimal", "Streetwear"],
  };
}

export function normalizeDiscoveredListing(
  raw: RawDiscoveredListing,
  knownBrands: string[]
): NormalizedShoeProduct | null {
  const title = (raw.title || "").trim();
  const price = parseInrPrice(raw.price);
  if (!title || price <= 0 || !raw.product_url) return null;

  let brandName = (raw.brand || "").trim();
  if (!brandName) {
    const found = knownBrands.find((b) =>
      new RegExp(`\\b${b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(title)
    );
    brandName = found || (raw.retailer && /official/i.test(raw.retailer) ? raw.retailer.replace(/\s+official/i, "").trim() : title.split(/\s+/)[0]);
  }

  const model = (raw.model || extractModelFromTitle(title, brandName)).trim();
  const color = extractColorFromTitle(title, raw.color);
  const suppliedSku = String(raw.sku || "").trim();
  const modelSlug = model.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const colorSlug = color.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "standard";
  const sku = suppliedSku || `AUTO-${modelSlug}-${colorSlug}`;

  const inferred = inferCategoryAndPurpose(title, raw.category);
  const origPrice = Math.max(price, parseInrPrice(raw.original_price) || price);
  const sizes = Array.isArray(raw.sizes)
    ? raw.sizes.map(normalizeUkSize).filter((size): size is number => size !== null)
    : [];

  const slugId = suppliedSku
    ? `shf-${toBrandId(brandName).replace("brd-", "")}-${suppliedSku.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${colorSlug}`
    : `shf-${toBrandId(brandName).replace("brd-", "")}-${modelSlug}-${colorSlug}`;

  return {
    id: slugId,
    brand_id: toBrandId(brandName),
    brand_name: brandName,
    product_name: title,
    model,
    sku,
    color,
    category: inferred.category,
    price,
    original_price: origPrice,
    currency: "INR",
    sizes_available: Array.from(new Set(sizes)).sort((a, b) => a - b),
    sizes_verified: sizes.length > 0,
    width: raw.width && raw.width.length > 0 ? raw.width : ["Regular"],
    purpose: raw.purpose && raw.purpose.length > 0 ? raw.purpose : inferred.purpose,
    style: raw.style && raw.style.length > 0 ? raw.style : inferred.style,
    cushioning: raw.cushioning || "Responsive EVA Foam Cushioning",
    support: raw.support || "Neutral Everyday Support",
    weight: raw.weight || "Not specified",
    specifications: raw.specifications || { Retailer: raw.retailer, Color: color },
    image_url: (raw.image_url || "").trim(),
    additional_images: Array.isArray(raw.additional_images) ? raw.additional_images : [],
    product_url: raw.product_url.trim(),
    retailer: raw.retailer.trim(),
    seller: (raw.seller || raw.retailer).trim(),
    source: raw.source,
    last_verified_at: null,
    availability_status: raw.in_stock === false ? "OUT_OF_STOCK" : "PENDING_VERIFICATION",
    offers: [
      {
        retailer: raw.retailer.trim(),
        seller: (raw.seller || raw.retailer).trim(),
        price,
        original_price: origPrice,
        url: raw.product_url.trim(),
        in_stock: raw.in_stock !== false,
      },
    ],
  };
}

