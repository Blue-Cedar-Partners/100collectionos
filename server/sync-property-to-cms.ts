/**
 * Keep Neon cms.properties in sync when portal Property / propertiesbase44 rows change.
 * cms.properties is the source of truth for public destination + property pages.
 */
import { getNeonPool } from "./neon-db.js";
import {
  asPlainObject,
  resolvePropDescriptionForCms,
  reviewsForSync,
} from "../src/lib/enrichedPropertyContent.js";
import { pickSyncedAliasedText } from "../src/lib/cmsPropertyText.js";
import {
  normalizeListingUrl,
  pickMatchingPropertyRow,
} from "../src/lib/propertyIdentity.js";

/** cms.properties columns that must bind as jsonb (node-pg JS arrays are NOT jsonb). */
const CMS_JSONB_COLUMNS = new Set([
  "images",
  "vrm_images",
  "photo_urls",
  "photo_alt_texts",
  "amenities",
  "filtered_amenities",
  "categories",
  "prop_categories",
  "tags",
  "reviews",
  "propdescription",
  "showcase_images_json",
]);

function asString(value: unknown) {
  if (value == null) return null;
  const s = String(value).trim();
  return s || null;
}

function toSqlValue(column: string, value: unknown) {
  if (!CMS_JSONB_COLUMNS.has(column)) return value;
  if (value == null || value === "") return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || trimmed === "[object Object]") return null;
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        JSON.parse(trimmed);
        return trimmed;
      } catch {
        return JSON.stringify(value);
      }
    }
    return JSON.stringify(value);
  }
  return JSON.stringify(value);
}

/** Ordered gallery URLs from images / photo_urls / vrm_images (string[], JSON string, or {url}[]). */
function asPhotoList(value: unknown): string[] | null {
  if (value == null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        return asPhotoList(JSON.parse(trimmed));
      } catch {
        return [trimmed];
      }
    }
    return [trimmed];
  }
  if (Array.isArray(value)) {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of value) {
      let url = "";
      if (typeof item === "string") url = item.trim();
      else if (item && typeof item === "object") {
        url = String(
          (item as { url?: unknown; src?: unknown }).url ||
            (item as { src?: unknown }).src ||
            ""
        ).trim();
      }
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push(url);
    }
    return out;
  }
  return null;
}

function asBool(value: unknown) {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return null;
}

function slugify(value: unknown) {
  return String(value || "")
    .toLowerCase()
    .trim()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeStatus(status: unknown, active: unknown) {
  const s = asString(status)?.toLowerCase();
  if (s) return s;
  if (active === false || active === "false") return "inactive";
  if (active === true || active === "true") return "active";
  return null;
}

/**
 * Copy structured listing JSON and reviews onto a cms.properties patch.
 * A plain internal_notes string never replaces an object already stored.
 * Missing, null, and empty reviews are left untouched.
 */
function applyListingContentPatch(
  patch: Record<string, unknown>,
  source: Record<string, any>,
  existingPropDescription: unknown
) {
  const resolved = resolvePropDescriptionForCms(source, existingPropDescription);
  if (resolved !== undefined) patch.propdescription = resolved;
  else delete patch.propdescription;

  const reviews = reviewsForSync(source);
  if (reviews) patch.reviews = reviews;
  else delete patch.reviews;
}

/** Merge a portal/Base44/supabase property shape into cms.properties. */
export async function syncPropertyRecordToCms(
  source: Record<string, any> | null | undefined,
  opts: { base44Id?: string | null; supabaseId?: string | null } = {}
) {
  if (!source || typeof source !== "object") return { ok: false as const, reason: "no_source" };

  const base44Id =
    asString(opts.base44Id) ||
    asString(source.base44_property_id) ||
    (asString(source.id) && !String(source.id).includes(":") && !/^\d+$/.test(String(source.id))
      ? asString(source.id)
      : null);
  const supabaseId =
    asString(opts.supabaseId) ||
    asString(source.supabase_property_id) ||
    asString(source._supabaseRowId) ||
    asString(source.row_id) ||
    (asString(source.id) && /^\d+$/.test(String(source.id)) ? asString(source.id) : null);

  const name =
    asString(source.property_name) ||
    asString(source.name) ||
    asString(source.title);
  const partnerName = asString(source.partner_name);
  const partnerId = asString(source.partner_id);
  const status = normalizeStatus(source.status, source.active);
  const active =
    asBool(source.active) ??
    (status === "active" || status === "live" ? true : status ? false : null);
  // Active listings are always portal-visible; ignore stale "Hidden" flags.
  const portalVisible =
    status === "active" || status === "live"
      ? true
      : asBool(source.portal_visible) ?? (status ? false : null);

  // Partner listing / VRM URL is stored on the row, but it is not a unique
  // identity — two properties can share the same booking URL.
  const listingUrl =
    asString(source.vrm_url) ||
    asString(source.listing_url) ||
    asString(source.url);
  const destination = asString(source.destination) || asString(source.market);
  const cmsId = base44Id ? `base44:${base44Id}` : supabaseId ? `supabase:${supabaseId}` : null;
  if (!cmsId && !listingUrl && !name) {
    return { ok: false as const, reason: "missing_identity" };
  }

  const patch: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
    synced_at: new Date().toISOString(),
  };

  const setStr = (cmsKey: string, value: unknown) => {
    if (value === undefined) return;
    patch[cmsKey] = asString(value);
  };
  const setNumStr = (cmsKey: string, value: unknown) => {
    if (value === undefined) return;
    if (value === null || value === "") {
      patch[cmsKey] = null;
      return;
    }
    patch[cmsKey] = String(value);
  };
  const setCoord = (cmsKey: string, value: unknown) => {
    if (value === undefined) return;
    if (value === null || value === "") {
      patch[cmsKey] = null;
      return;
    }
    const n = Number(value);
    patch[cmsKey] = Number.isFinite(n) ? n : null;
  };

  if (name) {
    patch.name = name;
    patch.property_name = name;
  }
  if (partnerName) patch.partner_name = partnerName;
  if (partnerId) patch.partner_id = partnerId;
  if (status) patch.status = status;
  if (active != null) patch.active = active;
  if (portalVisible != null) patch.portal_visible = portalVisible;
  if (destination) {
    patch.destination = destination;
    patch.market = destination;
  }
  if (listingUrl) {
    patch.listing_url = listingUrl;
    if (!source.url) patch.vrm_url = listingUrl;
  }
  if (asString(source.url)) patch.url = asString(source.url);
  if (asString(source.vrm_url)) patch.vrm_url = asString(source.vrm_url);
  if (asString(source.hundred_collection_url) || asString(source.onehundred_url)) {
    patch.hundred_collection_url =
      asString(source.hundred_collection_url) || asString(source.onehundred_url);
  }

  // Location / geo — allow explicit clears from property detail editors.
  if (source.address !== undefined) patch.address = asString(source.address);
  if (source.location_full !== undefined) patch.location_full = asString(source.location_full);
  if (source.location_city !== undefined) patch.location_city = asString(source.location_city);
  if (source.location_state !== undefined) patch.location_state = asString(source.location_state);
  if (source.location_country !== undefined) patch.location_country = asString(source.location_country);
  setCoord("latitude", source.latitude);
  setCoord("longitude", source.longitude);

  // SEO + copy — only write non-empty values. propertiesbase44 often has null SEO
  // while cms.properties holds the optimized titles; never blank CMS on a partial sync.
  if (source.seo_title !== undefined) {
    const seoTitle = asString(source.seo_title);
    if (seoTitle) patch.seo_title = seoTitle;
  }
  if (source.seo_description !== undefined) {
    const seoDescription = asString(source.seo_description);
    if (seoDescription) patch.seo_description = seoDescription;
  }
  if (source.excerpt !== undefined || source.short_summary !== undefined) {
    const excerpt = pickSyncedAliasedText(source.excerpt, source.short_summary) ?? null;
    patch.excerpt = excerpt;
    patch.short_summary = excerpt;
  }
  if (source.text !== undefined || source.description !== undefined) {
    const text = pickSyncedAliasedText(source.text, source.description) ?? null;
    patch.text = text;
    patch.description = text;
  }
  if (source.headline !== undefined) patch.headline = asString(source.headline);
  if (source.unique_feature !== undefined || source.unique_features !== undefined) {
    const u = pickSyncedAliasedText(source.unique_feature, source.unique_features) ?? null;
    patch.unique_feature = u;
    patch.unique_features = u;
  }
  if (source.why_onehundred !== undefined || source.why_100_collection !== undefined) {
    const w = pickSyncedAliasedText(source.why_onehundred, source.why_100_collection) ?? null;
    patch.why_onehundred = w;
    patch.why_100_collection = w;
  }
  setStr("best_fit_guest", source.best_fit_guest);
  setStr("design_style_notes", source.design_style_notes);
  setStr("designed_by", source.designed_by);
  setStr("designer_name", source.designer_name);
  // Staff notes and listing JSON are different fields. A plain internal_notes
  // string is stored on internal_notes only. propdescription is finalized
  // after the current cms row is loaded so this string cannot replace the object.
  if (typeof source.internal_notes === "string" && !asPlainObject(source.internal_notes)) {
    const note = asString(source.internal_notes);
    if (note && note !== "[object Object]") patch.internal_notes = note;
  }

  // Specs
  setNumStr("bedrooms", source.bedrooms);
  setNumStr("bathrooms", source.bathrooms);
  setNumStr("half_bathrooms", source.half_bathrooms);
  if (source.sleeps !== undefined || source.occupancy !== undefined) {
    const sleeps = source.sleeps ?? source.occupancy;
    setNumStr("sleeps", sleeps);
    setNumStr("occupancy", sleeps);
  }
  if (source.property_type !== undefined || source.house_type !== undefined) {
    const t = asString(source.property_type ?? source.house_type);
    patch.property_type = t;
    patch.house_type = t;
  }

  // Ops / publishing metadata
  setStr("onboarding_status", source.onboarding_status);
  setStr("photography_status", source.photography_status);
  if (source.launch_date !== undefined) patch.launch_date = asString(source.launch_date);
  if (source.removal_date !== undefined) patch.removal_date = asString(source.removal_date);
  if (source.pet_friendly !== undefined) {
    patch.pet_friendly =
      source.pet_friendly === true ||
      source.pet_friendly === "true" ||
      source.pet_friendly === 1 ||
      source.pet_friendly === "1";
  }
  if (source.pet_policy_url !== undefined) patch.pet_policy_url = asString(source.pet_policy_url);
  if (source.archived_at !== undefined) patch.archived_at = source.archived_at || null;
  if (source.archived_by_user_id !== undefined) {
    patch.archived_by_user_id = asString(source.archived_by_user_id);
  }
  if (source.offboarding_status !== undefined) {
    patch.offboarding_status = asString(source.offboarding_status);
  }
  if (source.offboarding_reason !== undefined) {
    patch.offboarding_reason = asString(source.offboarding_reason);
  }
  if (source.offboarding_initiated_at !== undefined) {
    patch.offboarding_initiated_at = source.offboarding_initiated_at || null;
  }
  if (source.offboarding_initiated_by !== undefined) {
    patch.offboarding_initiated_by = asString(source.offboarding_initiated_by);
  }
  if (source.offboarding_approved_at !== undefined) {
    patch.offboarding_approved_at = source.offboarding_approved_at || null;
  }
  if (source.offboarding_approved_by !== undefined) {
    patch.offboarding_approved_by = asString(source.offboarding_approved_by);
  }
  if (source.termination_date !== undefined) {
    patch.termination_date = asString(source.termination_date);
  }
  if (source.photo_alt_texts !== undefined) {
    patch.photo_alt_texts = Array.isArray(source.photo_alt_texts)
      ? source.photo_alt_texts.map((a: unknown) => String(a ?? ""))
      : asPhotoList(source.photo_alt_texts) || [];
  }

  // Taxonomies / amenities
  if (source.amenities !== undefined) {
    patch.amenities = asPhotoList(source.amenities) || [];
  }
  if (source.filtered_amenities !== undefined) {
    patch.filtered_amenities = asPhotoList(source.filtered_amenities) || [];
  }
  if (source.categories !== undefined) {
    patch.categories = asPhotoList(source.categories) || [];
  }
  if (source.prop_categories !== undefined) {
    patch.prop_categories = asPhotoList(source.prop_categories) || [];
  }

  if (base44Id) patch.base44_property_id = base44Id;
  if (supabaseId) patch.supabase_property_id = supabaseId;
  if (asString(source.slug) || name) patch.slug = asString(source.slug) || slugify(name);
  if (asString(source.source)) patch.source = asString(source.source);
  else if (base44Id) patch.source = "base44";
  else if (supabaseId) patch.source = "supabase";
  if (source.partner_sort_order != null && source.partner_sort_order !== "") {
    const order = Number(source.partner_sort_order);
    if (Number.isFinite(order)) patch.partner_sort_order = order;
  }

  // Gallery order for the public site (cms.properties.images is authoritative).
  // Prefer the field the caller actually sent so reorder/delete persists.
  let gallery: string[] | null = null;
  if (source.images !== undefined) gallery = asPhotoList(source.images);
  else if (source.photo_urls !== undefined) gallery = asPhotoList(source.photo_urls);
  else if (source.vrm_images !== undefined) gallery = asPhotoList(source.vrm_images);
  // Full public rows always include `images` (often []); if empty, fall back to photo_urls.
  if (gallery && gallery.length === 0 && source.photo_urls !== undefined) {
    const fromPhotos = asPhotoList(source.photo_urls);
    if (fromPhotos && fromPhotos.length) gallery = fromPhotos;
  }
  if (gallery) {
    patch.images = gallery;
    patch.vrm_images = gallery;
    patch.photo_urls = gallery;
    patch.property_image = gallery[0] || null;
    patch.photo_count = String(gallery.length);
  }
  if (source.photo_alt_texts !== undefined) {
    const alts = Array.isArray(source.photo_alt_texts)
      ? source.photo_alt_texts.map((a) => String(a ?? ""))
      : asPhotoList(source.photo_alt_texts) || [];
    patch.photo_alt_texts = alts;
  }

  const pool = getNeonPool();
  const ids = [cmsId, base44Id, supabaseId, listingUrl].filter(Boolean) as string[];
  const incomingIdentity = {
    cmsId,
    base44Id,
    supabaseId,
    property_name: name,
    name,
    listing_url: listingUrl,
    vrm_url: asString(source.vrm_url) || listingUrl,
    url: asString(source.url),
  };

  const identitySelect = `SELECT id, base44_property_id, supabase_property_id, name, property_name,
            listing_url, vrm_url, url
     FROM cms.properties`;

  const { rows: identityRows } = await pool.query(
    `${identitySelect}
     WHERE ($1::text IS NOT NULL AND id = $1)
        OR ($2::text IS NOT NULL AND (id = 'base44:' || $2 OR base44_property_id = $2))
        OR ($3::text IS NOT NULL AND (id = 'supabase:' || $3 OR supabase_property_id = $3))
     ORDER BY CASE WHEN id LIKE 'base44:%' THEN 0 ELSE 1 END`,
    [cmsId, base44Id, supabaseId]
  );

  let matched = pickMatchingPropertyRow(identityRows, incomingIdentity) || identityRows[0] || null;

  // Legacy rows may lack ids. Fall back to URL only when the candidate is the
  // same property (no conflicting base44 id, and a compatible name).
  if (!matched && listingUrl) {
    const normalizedUrl = normalizeListingUrl(listingUrl);
    const { rows: urlRows } = await pool.query(
      `${identitySelect}
       WHERE listing_url IN ($1, $2) OR vrm_url IN ($1, $2) OR url IN ($1, $2)`,
      [listingUrl, normalizedUrl || listingUrl]
    );
    matched = pickMatchingPropertyRow(urlRows, incomingIdentity);
  }

  if (matched?.id) {
    let targetId = String(matched.id);
    // Canonical CMS id is base44:{id}. If we matched a supabase:* twin but have a
    // Base44 id, rekey onto the canonical row and drop the old twin.
    if (cmsId && targetId !== cmsId && cmsId.startsWith("base44:")) {
      const { rows: canon } = await pool.query(
        `SELECT id FROM cms.properties WHERE id = $1 LIMIT 1`,
        [cmsId]
      );
      if (canon[0]?.id) {
        // Canonical already exists — update it, then delete the matched twin.
        targetId = cmsId;
        if (targetId !== matched.id) {
          await pool.query(`DELETE FROM cms.properties WHERE id = $1`, [matched.id]);
        }
      } else {
        await pool.query(
          `UPDATE cms.properties
           SET id = $2,
               base44_property_id = COALESCE($3, base44_property_id),
               source = 'base44',
               updated_at = now(),
               synced_at = now()
           WHERE id = $1`,
          [targetId, cmsId, base44Id || null]
        );
        targetId = cmsId;
      }
    }

    const { rows: targetRows } = await pool.query(
      `SELECT propdescription FROM cms.properties WHERE id = $1 LIMIT 1`,
      [targetId]
    );
    applyListingContentPatch(patch, source, targetRows[0]?.propdescription);

    const keys = Object.keys(patch);
    const sets = keys
      .map((k, i) =>
        CMS_JSONB_COLUMNS.has(k) ? `"${k}" = $${i + 2}::jsonb` : `"${k}" = $${i + 2}`
      )
      .join(", ");
    const { rowCount } = await pool.query(
      `UPDATE cms.properties SET ${sets} WHERE id = $1`,
      [targetId, ...keys.map((k) => toSqlValue(k, patch[k]))]
    );

    // Drop any leftover twin rows for the same listing identity.
    if (base44Id || supabaseId || listingUrl) {
      await pool.query(
        `DELETE FROM cms.properties
         WHERE id <> $1
           AND (
             ($2::text IS NOT NULL AND (id = 'base44:' || $2 OR base44_property_id = $2))
             OR ($3::text IS NOT NULL AND (id = 'supabase:' || $3 OR supabase_property_id = $3))
           )`,
        [targetId, base44Id || null, supabaseId || null]
      );
    }

    return { ok: true as const, id: targetId, updated: rowCount || 0, created: false };
  }

  if (!cmsId) return { ok: false as const, reason: "no_cms_id" };

  applyListingContentPatch(patch, source, null);
  const insertPatch = {
    id: cmsId,
    created_at: new Date().toISOString(),
    ...patch,
  };
  const keys = Object.keys(insertPatch);
  const cols = keys.map((k) => `"${k}"`).join(", ");
  const placeholders = keys
    .map((k, i) => (CMS_JSONB_COLUMNS.has(k) ? `$${i + 1}::jsonb` : `$${i + 1}`))
    .join(", ");
  await pool.query(
    `INSERT INTO cms.properties (${cols}) VALUES (${placeholders})
     ON CONFLICT (id) DO UPDATE SET ${keys
       .filter((k) => k !== "id" && k !== "created_at")
       .map((k) => `"${k}" = EXCLUDED."${k}"`)
       .join(", ")}`,
    keys.map((k) => toSqlValue(k, insertPatch[k as keyof typeof insertPatch]))
  );
  return { ok: true as const, id: cmsId, updated: 1, created: true, matchedIds: ids };
}
