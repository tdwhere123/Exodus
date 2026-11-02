/**
 * Display authority for model unit prices.
 * Unknown / non-finite prices must show「未知」, never「免费」or a fabricated 0.
 * A real numeric zero is shown as "0" (distinct from unknown).
 */
export function formatModelPrice(price: number | null | undefined): string {
  if (price === null || price === undefined) return "未知";
  if (typeof price !== "number" || !Number.isFinite(price)) return "未知";
  return String(price);
}

/** True when a price value is considered unknown for display/billing. */
export function isModelPriceUnknown(price: number | null | undefined): boolean {
  return price === null || price === undefined || typeof price !== "number" || !Number.isFinite(price);
}
