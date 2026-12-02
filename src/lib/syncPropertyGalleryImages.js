import { base44 } from "@/api/base44Client";
import { cms } from "@/lib/cms";

/**
 * Keep Property.photo_urls, propertiesbase44.images, and cms.properties
 * galleries in sync (order matters for the public site).
 * Creates/links the public Supabase row when supabase_property_id is missing.
 * Prefer durable blob URLs in `images` (from /api/blob/upload or ingest).
 */

export function normalizeGalleryUrls(images) {
  if (!Array.isArray(images)) return [];
  const seen = new Set();
  const out = [];
  for (const item of images) {
    const url = String(item || "").trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

function validSbId(id) {
  if (id == null) return null;
  const s = String(id).trim();
  if (!s || s === "null" || s === "undefined") return null;
  return s;
}

function invokeError(res) {
  return res?.data?.error || res?.error || null;
}

/**
 * @param {object} opts
 * @param {string} [opts.propertyId] Base44 Property id
 * @param {string} [opts.supabasePropertyId] propertiesbase44 id / row_id
 * @param {string[]} opts.images Final ordered URL list
 * @param {object} [opts.seed] Fields used when creating a missing Supabase row
 * @param {string} [opts.listingUrl] Fallback lookup / seed listing URL
 * @returns {Promise<{ supabasePropertyId: string|null, images: string[], property: object|null }>}
 */
export async function syncPropertyGalleryImages({
  propertyId,
  supabasePropertyId,
  images,
  seed = {},
  listingUrl,
} = {}) {
  const urls = normalizeGalleryUrls(images);
  let sbId = validSbId(supabasePropertyId);
  const lookup = listingUrl || seed.listing_url || seed.vrm_url || seed.url || null;

  const imagePayload = {
    images: urls,
    vrm_images: urls,
    property_image: urls[0] || null,
    photo_count: String(urls.length),
  };

  let propertyRow = null;

  async function updateSb(id) {
    const res = await base44.functions.invoke("supabaseProperties", {
      action: "update",
      id,
      data: imagePayload,
      url: lookup || undefined,
    });
    const err = invokeError(res);
    if (err) throw new Error(typeof err === "string" ? err : err.message || "update failed");
    return res.data?.property || res?.property || null;
  }

  async function resolveSbId() {
    if (sbId) {
      try {
        const got = await base44.functions.invoke("supabaseProperties", {
          action: "get",
          id: sbId,
        });
        const existing = got.data?.property || got?.property;
        if (existing?.id != null) return String(existing.id);
      } catch {
        /* continue */
      }
    }
    if (lookup) {
      try {
        const found = await base44.functions.invoke("supabaseProperties", {
          action: "get_by_url",
          url: lookup,
        });
        const existing = found.data?.property || found?.property;
        if (existing?.id != null) return String(existing.id);
      } catch {
        /* continue */
      }
    }
    return sbId;
  }

  // 1) Write public gallery row (best-effort — never block Neon/cms write).
  try {
    if (sbId) {
      try {
        propertyRow = await updateSb(sbId);
      } catch (firstErr) {
        // Stale portal ids (e.g. source_id 1269 vs canonical row 521) — resolve + retry.
        const resolved = await resolveSbId();
        if (resolved && resolved !== String(sbId)) {
          sbId = resolved;
          propertyRow = await updateSb(sbId);
        } else {
          throw firstErr;
        }
      }
    } else {
      sbId = await resolveSbId();
      if (sbId) {
        propertyRow = await updateSb(sbId);
      } else {
        const createData = {
          property_name: seed.property_name || seed.name,
          market: seed.market || seed.destination,
          listing_url: lookup || null,
          address: seed.address || seed.location_full || null,
          bedrooms: seed.bedrooms ?? null,
          bathrooms: seed.bathrooms ?? null,
          sleeps: seed.sleeps ?? seed.occupancy ?? null,
          property_type: seed.property_type || seed.house_type || null,
          status: seed.status || "active",
          partner_name: seed.partner_name || null,
          partner_id: seed.partner_id || null,
          portal_visible: seed.portal_visible ?? true,
          onboarding_status: seed.onboarding_status || "complete",
          photography_status: seed.photography_status || "approved",
          excerpt: seed.excerpt || seed.short_summary || null,
          text: seed.text || seed.description || null,
          unique_feature: seed.unique_feature || seed.unique_features || null,
          internal_notes: seed.internal_notes || null,
          photo_urls: urls,
          ...imagePayload,
        };
        const res = await base44.functions.invoke("supabaseProperties", {
          action: "create",
          data: createData,
        });
        const err = invokeError(res);
        if (err) throw new Error(typeof err === "string" ? err : "create failed");
        propertyRow = res.data?.property || res?.property || null;
        sbId = propertyRow?.id != null ? String(propertyRow.id) : null;
      }
    }
    if (propertyRow?.id != null) sbId = String(propertyRow.id);
  } catch (e) {
    console.warn(
      "[syncPropertyGalleryImages] supabase gallery write failed (continuing to cms):",
      e?.message || e
    );
  }

  // 2) Mirror onto Base44 Property (portal entity).
  if (propertyId) {
    try {
      let existingUrls = [];
      let existingAlts = [];
      try {
        const prop = await base44.entities.Property.get(propertyId);
        existingUrls = Array.isArray(prop?.photo_urls) ? prop.photo_urls : [];
        existingAlts = Array.isArray(prop?.photo_alt_texts) ? prop.photo_alt_texts : [];
      } catch {
        /* new / missing entity */
      }
      const altByUrl = new Map();
      existingUrls.forEach((u, i) => {
        const alt = String(existingAlts[i] || "").trim();
        if (u && alt) altByUrl.set(u, alt);
      });
      const remappedAlts = urls.map((u) => altByUrl.get(u) || "");

      const patch = { photo_urls: urls, photo_alt_texts: remappedAlts };
      if (sbId) patch.supabase_property_id = String(sbId);
      await base44.entities.Property.update(propertyId, patch);

      // Custom per-image alts via vision (Base44 LLM / OpenAI). Replaces empty
      // or template alts so newly pulled galleries don't keep generic copy.
      if (urls.length) {
        base44.functions
          .invoke("generatePropertyAltText", {
            property_id: propertyId,
            use_vision: true,
            replace_generic: true,
            vision_limit: Math.max(48, urls.length),
          })
          .catch((e) => console.warn("[syncPropertyGalleryImages] alt ensure failed", e?.message || e));
      }
    } catch (e) {
      console.warn("[syncPropertyGalleryImages] Property entity update failed:", e?.message || e);
    }
  }

  // 3) Neon cms.properties — source of truth for the live site. Always attempt.
  const cmsIds = [
    propertyId ? `base44:${propertyId}` : null,
    sbId ? `supabase:${sbId}` : null,
    // Also try legacy/stale ids so twin rows stay aligned.
    supabasePropertyId && String(supabasePropertyId) !== String(sbId)
      ? `supabase:${supabasePropertyId}`
      : null,
    sbId || null,
    propertyId || null,
  ].filter(Boolean);
  const galleryPatch = {
    images: urls,
    vrm_images: urls,
    photo_urls: urls,
    property_image: urls[0] || null,
    photo_count: String(urls.length),
  };
  const updatedCms = new Set();
  for (const cmsId of cmsIds) {
    if (updatedCms.has(cmsId)) continue;
    try {
      const res = await cms.update("properties", cmsId, galleryPatch);
      if (!res?.error) updatedCms.add(cmsId);
      else console.warn("[syncPropertyGalleryImages] cms update error", cmsId, res.error);
    } catch (e) {
      console.warn("[syncPropertyGalleryImages] cms gallery sync failed", cmsId, e?.message || e);
    }
  }
  if (updatedCms.size === 0) {
    throw new Error("Gallery order could not be saved to Neon cms.properties");
  }

  return {
    supabasePropertyId: sbId,
    images: urls,
    property: propertyRow,
  };
}
