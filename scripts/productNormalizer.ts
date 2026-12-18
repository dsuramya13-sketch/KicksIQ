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
  sizes?: Array<number | string>;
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
    brandName = found || title.split(/\s+/)[0];
  }

  const model = (raw.model || extractModelFromTitle(title, brandName)).trim();
  const color = extractColorFromTitle(title, raw.color);
  const sku = (
    raw.sku ||
    `${brandName.slice(0, 3).toUpperCase()}-${model.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toUpperCase()}-${color.slice(0, 3).toUpperCase()}`
  ).trim();

  const inferred = inferCategoryAndPurpose(title, raw.category);
  const origPrice = Math.max(price, parseInrPrice(raw.original_price) || price);
  const sizes = Array.isArray(raw.sizes) && raw.sizes.length > 0
    ? raw.sizes.map((s) => Number(String(s).replace(/[^0-9.]/g, ""))).filter((n) => n >= 5 && n <= 12)
    : [6, 7, 8, 9, 10, 11];

  const slugId = `shf-${toBrandId(brandName).replace("brd-", "")}-${sku.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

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
