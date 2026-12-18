import { NormalizedShoeProduct } from "./productNormalizer";

export interface UserShoeProfile {
  heightCm: number;
  weightKg: number;
  gender?: string;
  age?: number;
  ukSize: number;
  footLengthCm?: number;
  footWidth: "Narrow" | "Regular" | "Wide";
  preferredFit: "Snug" | "Regular" | "Relaxed";
  budgetMin: number;
  budgetMax: number;
  purposes: string[];
  styles: string[];
  preferredBrand?: string;
  preferredColor?: string;
}

export interface RankedShoeResult {
  product: NormalizedShoeProduct;
  matchScore: number;
  matchLabel: "Excellent Fit" | "Great Alternative" | "Worth Checking";
  isExactSizeMatch: boolean;
  nearbySizesAvailable: number[];
  whyRecommended: string[];
}

/**
 * Evaluates size availability, foot width, preferred fit, intended usage,
 * cushioning/support (using height & weight strictly as supplementary context),
 * budget compatibility, and style preference.
 * Nearby sizes are NEVER returned as exact matches—they are separated as alternatives.
 */
export function rankDynamicRecommendations(
  products: NormalizedShoeProduct[],
  profile: UserShoeProfile
): { exactMatches: RankedShoeResult[]; nearbySizeAlternatives: RankedShoeResult[] } {
  const exactMatches: RankedShoeResult[] = [];
  const nearbySizeAlternatives: RankedShoeResult[] = [];
  const targetSize = Number(profile.ukSize);

  for (const product of products) {
    if (product.availability_status === "DISCONTINUED" || product.availability_status === "OUT_OF_STOCK") {
      continue;
    }

    // Strict budget check (allow slight 10% flex only if zero matches otherwise, here strict filter first)
    if (product.price > profile.budgetMax || product.price < profile.budgetMin) {
      continue;
    }

    const hasExactSize = product.sizes_available.includes(targetSize);
    const nearbySizes = product.sizes_available.filter(
      (s) => Math.abs(s - targetSize) > 0 && Math.abs(s - targetSize) <= 1
    );

    if (!hasExactSize && nearbySizes.length === 0) {
      continue;
    }

    let score = 40;
    const reasons: string[] = [];

    if (hasExactSize) {
      score += 20;
      reasons.push(`Exact UK ${targetSize} size in stock`);
    } else {
      score -= 10;
      reasons.push(`Nearby size alternative available (UK ${nearbySizes.join(", ")})`);
    }

    // Foot width & preferred fit
    if (product.width.includes(profile.footWidth)) {
      score += 10;
      reasons.push(`Compatible with ${profile.footWidth} foot width`);
    } else if (profile.footWidth === "Wide") {
      score -= 12;
    }

    if (profile.preferredFit === "Relaxed" && product.width.includes("Wide")) {
      score += 5;
      reasons.push("Roomier forefoot supports your Relaxed fit preference");
    } else if (profile.preferredFit === "Snug" && product.width.includes("Narrow")) {
      score += 5;
      reasons.push("Contoured midfoot delivers a Snug lockdown");
    }

    // Intended usage
    const matchedPurposes = profile.purposes.filter((p) =>
      product.purpose.some((pp) => pp.toLowerCase() === p.toLowerCase())
    );
    if (matchedPurposes.length > 0) {
      score += Math.min(18, matchedPurposes.length * 8);
      reasons.push(`Suitable for ${matchedPurposes.slice(0, 2).join(" & ")}`);
    }

    // Supplementary height/weight context for cushioning & support (never used for shoe size)
    const cush = product.cushioning.toLowerCase();
    if (profile.weightKg >= 82 && /(boost|gel|nitro|max|reactx|hovr|helion|dna loft)/.test(cush)) {
      score += 6;
      reasons.push("High-density cushioning supports higher impact loads");
    } else if (profile.weightKg < 65) {
      const weightNum = parseInt(product.weight.replace(/[^0-9]/g, ""), 10);
      if (weightNum > 0 && weightNum <= 310) {
        score += 5;
        reasons.push(`Lightweight ${product.weight} construction keeps stride agile`);
      }
    }

    // Budget compatibility
    score += 10;
    reasons.push(`Fits your budget at ₹${product.price.toLocaleString("en-IN")}`);

    // Style & brand/color preference
    const matchedStyles = profile.styles.filter((s) =>
      product.style.some((ps) => ps.toLowerCase() === s.toLowerCase())
    );
    if (matchedStyles.length > 0) {
      score += Math.min(8, matchedStyles.length * 4);
      reasons.push(`Matches your ${matchedStyles[0]} style`);
    }

    if (profile.preferredBrand && profile.preferredBrand !== "All" && product.brand_name === profile.preferredBrand) {
      score += 5;
    }

    const finalScore = Math.max(55, Math.min(98, Math.round(score)));
    const matchLabel =
      finalScore >= 90 ? "Excellent Fit" : finalScore >= 82 ? "Great Alternative" : "Worth Checking";

    const rankedItem: RankedShoeResult = {
      product,
      matchScore: finalScore,
      matchLabel,
      isExactSizeMatch: hasExactSize,
      nearbySizesAvailable: nearbySizes,
      whyRecommended: reasons.slice(0, 4),
    };

    if (hasExactSize) {
      exactMatches.push(rankedItem);
    } else {
      nearbySizeAlternatives.push(rankedItem);
    }
  }

  exactMatches.sort((a, b) => b.matchScore - a.matchScore);
  nearbySizeAlternatives.sort((a, b) => b.matchScore - a.matchScore);

  return { exactMatches, nearbySizeAlternatives };
}
