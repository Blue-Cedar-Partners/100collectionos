/**
 * Normalize Neon cms.properties rows for portal UI (Base44 / propertiesbase44 aliases).
 * cms.properties is the source of truth for property content on portal + public site.
 */

export function normalizeCmsProperty(row) {
  if (!row || typeof row !== "object") return null;
  const name = row.property_name || row.name || "";
  const market = row.market || row.destination || null;
  const listingUrl = row.listing_url || row.url || row.vrm_url || null;
  const sleeps = row.sleeps || row.occupancy || null;
  const propertyType = row.property_type || row.house_type || null;
  const images = Array.isArray(row.images)
    ? row.images
    : Array.isArray(row.photo_urls)
      ? row.photo_urls
      : [];

  return {
    ...row,
    name,
    property_name: name,
    market,
    destination: row.destination || row.market || null,
    listing_url: listingUrl,
    url: row.url || listingUrl,
    vrm_url: row.vrm_url || listingUrl,
    sleeps,
    occupancy: row.occupancy || sleeps,
    property_type: propertyType,
    house_type: row.house_type || propertyType,
    why_onehundred: row.why_onehundred || row.why_100_collection || null,
    excerpt: row.excerpt || row.short_summary || null,
    text: row.text || row.description || null,
    images,
    photo_urls: Array.isArray(row.photo_urls) ? row.photo_urls : images,
    created_date: row.created_at || row.created_date || null,
    updated_date: row.updated_at || row.updated_date || row.created_at || null,
    supabase_property_id:
      row.supabase_property_id ||
      (String(row.id || "").startsWith("supabase:")
        ? String(row.id).replace(/^supabase:/, "")
        : null),
    base44_property_id:
      row.base44_property_id ||
      (String(row.id || "").startsWith("base44:")
        ? String(row.id).replace(/^base44:/, "")
        : null),
  };
}

/** Prefer canonical base44:* CMS rows when twin leftovers remain. */
export function dedupeCmsProperties(rows) {
  const byKey = new Map();
  for (const raw of rows || []) {
    const p = normalizeCmsProperty(raw);
    if (!p) continue;
    const key = [
      String(p.supabase_property_id || "").trim(),
      String(p.partner_name || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ""),
      String(p.name || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ""),
      String(p.vrm_url || p.listing_url || p.url || "")
        .toLowerCase()
        .replace(/\/+$/, ""),
    ].join("::");
    const prev = byKey.get(key);
    const prefer =
      !prev ||
      (String(p.id || "").startsWith("base44:") &&
        !String(prev.id || "").startsWith("base44:")) ||
      (String(p.status || "").toLowerCase() === "active" &&
        String(prev.status || "").toLowerCase() !== "active");
    if (prefer) byKey.set(key, p);
  }
  return [...byKey.values()];
}

export async function listCmsProperties(
  filters = null,
  search = null,
  limit = 5000,
  { lite = false } = {}
) {
  const { cms } = await import("@/lib/cms");
  const res = await cms.list("properties", filters, search, limit, { lite });
  return dedupeCmsProperties(res?.items || []);
}

export async function getCmsProperty(ids) {
  const { cms } = await import("@/lib/cms");
  const candidates = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
  for (const id of candidates) {
    try {
      const res = await cms.get("properties", id);
      const item = res?.item || res?.data || res;
      const normalized = normalizeCmsProperty(item);
      if (normalized) return normalized;
    } catch {
      // try next id
    }
  }
  return null;
}
