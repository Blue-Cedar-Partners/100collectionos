/**
 * Normalize Neon cms.properties rows for portal UI (Base44 / propertiesbase44 aliases).
 * cms.properties is the source of truth for property content on portal + public site.
 */

import { readAliasedCmsText } from "./cmsPropertyText.js";
import {
  cmsGalleryWasStored,
  readAuthoritativeGallery,
} from "./cmsPropertyGallery.js";

export function normalizeCmsProperty(row) {
  if (!row || typeof row !== "object") return null;
  const name = row.property_name || row.name || "";
  const market = row.market || row.destination || null;
  const listingUrl = row.listing_url || row.url || row.vrm_url || null;
  const sleeps = row.sleeps || row.occupancy || null;
  const propertyType = row.property_type || row.house_type || null;
  const images = readAuthoritativeGallery(row);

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
    why_onehundred: readAliasedCmsText(row.why_onehundred, row.why_100_collection),
    why_100_collection: readAliasedCmsText(row.why_100_collection, row.why_onehundred),
    unique_feature: readAliasedCmsText(row.unique_feature, row.unique_features),
    unique_features: readAliasedCmsText(row.unique_features, row.unique_feature),
    excerpt: readAliasedCmsText(row.excerpt, row.short_summary),
    short_summary: readAliasedCmsText(row.short_summary, row.excerpt),
    text: readAliasedCmsText(row.text, row.description),
    description: readAliasedCmsText(row.description, row.text),
    images,
    photo_urls: images,
    vrm_images: images,
    property_image: images[0] || row.property_image || null,
    cms_gallery_stored: cmsGalleryWasStored(row),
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

/** Normalize partner names for tolerant joins (whitespace / punctuation). */
export function normalizePartnerKey(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

/**
 * Portal "Active" property — cms.properties SoT.
 * Matches the Properties page: status active and not archived.
 */
export function isCmsPropertyActive(property) {
  if (!property) return false;
  if (property.archived_at) return false;
  return String(property.status || "").toLowerCase() === "active";
}

/**
 * Build partner → active property counts from cms.properties rows.
 * Prefer partner_id, with partner_name / normalized-name fallbacks for UI lookup.
 */
export function buildActiveCountByPartner(rows = []) {
  const byId = Object.create(null);
  const byName = Object.create(null);
  const byNorm = Object.create(null);

  for (const row of rows) {
    if (!isCmsPropertyActive(row)) continue;
    if (row.partner_id) {
      const id = String(row.partner_id);
      byId[id] = (byId[id] || 0) + 1;
    }
    if (row.partner_name) {
      const name = String(row.partner_name);
      byName[name] = (byName[name] || 0) + 1;
      const norm = normalizePartnerKey(name);
      if (norm) byNorm[norm] = (byNorm[norm] || 0) + 1;
    }
  }

  return { byId, byName, byNorm };
}

/** Resolve an active count for a partner row (id and/or name). */
export function getActiveCountForPartner(counts, partner) {
  if (!counts || !partner) return 0;
  const id = partner.base44_partner_id || partner.partner_id || partner.id;
  const name = partner.partner_name || partner.company_name;
  const norm = normalizePartnerKey(name);
  // Prefer partner_name counts so stale/mismatched partner_id values cannot
  // under-count (e.g. Holiday Isle had 19 actives on an orphan partner_id).
  const byName = (name && counts.byName[name]) || 0;
  const byNorm = (norm && counts.byNorm[norm]) || 0;
  const byId = (id && counts.byId[String(id)]) || 0;
  return Math.max(byName, byNorm, byId);
}

export async function getCmsProperty(ids, expected = {}) {
  const { cms } = await import("@/lib/cms");
  const {
    incomingBase44Id,
    looksLikeListingUrl,
    namesConflict,
    rowBase44Id,
  } = await import("@/lib/propertyIdentity");
  const candidates = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
  const expectedBase44Id = incomingBase44Id(expected) || String(expected.base44_property_id || expected.base44Id || "").trim();
  for (const id of candidates) {
    try {
      const res = await cms.get("properties", id, {
        name: expected.property_name || expected.name,
        property_name: expected.property_name || expected.name,
        base44_property_id: expectedBase44Id || undefined,
        supabase_property_id: expected.supabase_property_id || expected.supabaseId || undefined,
      });
      const item = res?.item || res?.data || res;
      if (!item || item.error || res?.error) continue;
      const normalized = normalizeCmsProperty(item);
      if (!normalized) continue;
      const rowId = rowBase44Id(normalized);
      if (expectedBase44Id && rowId && rowId !== expectedBase44Id) continue;
      if (looksLikeListingUrl(id) && namesConflict(expected, normalized)) continue;
      return normalized;
    } catch {
      // try next id
    }
  }
  return null;
}
