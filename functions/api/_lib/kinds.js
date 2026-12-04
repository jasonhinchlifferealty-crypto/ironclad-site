/**
 * What kind of listing is this? The board feed mixes houses for sale with vacant land,
 * commercial property, and rentals/leases (whose "price" is a monthly rent or a rate per
 * square foot). Market statistics must only ever be built from homes for sale.
 *
 *   "home"        a residential home for sale            → counted in every statistic
 *   "multi"       duplex / multi-family for sale         → shown, matched to buyers, not in home stats
 *   "land"        vacant land or lots for sale           → shown, never in statistics
 *   "commercial"  commercial property for sale           → shown, never in statistics
 *   "other"       anything else for sale (farm, etc.)    → shown, never in statistics
 *   "lease"       rental, lease, or a placeholder price  → not shown at all
 */
const MIN_SALE_PRICE = 20000;   // below this, a non-land "price" is a rent, a rate, or a $1 placeholder
const MIN_STATED_SALE = 10000;  // same test when the feed explicitly says "Sale"

export function kindOf(l) {
  const d = (l && l.details) || {};
  const pt = String(d.propertyType || "").toLowerCase();
  const style = String(d.style || "").toLowerCase();
  const cls = String((l && l.class) || "").toLowerCase();
  const deal = String((l && l.type) || "").toLowerCase();
  const price = parseFloat(l && l.listPrice);

  if (/lease|rent/.test(deal)) return "lease";
  if (!(price > 0)) return "lease";
  if (/land|acreage/.test(pt) || /\blots?\b/.test(pt) || /vacant lot/.test(style)) return "land";
  if (price < (deal === "sale" ? MIN_STATED_SALE : MIN_SALE_PRICE)) return "lease";
  if (/commercial|business|industrial|office|retail/.test(pt) || (!pt && /commercial/.test(cls))) return "commercial";
  if (/multi/.test(pt)) return "multi";
  if (/resid|condo|single|mini|mobile|home|house|cottage/.test(pt) || (!pt && (!cls || /resid|condo/.test(cls)))) return "home";
  return "other";
}

export const KINDS = ["home", "multi", "land", "commercial", "other", "lease"];
