/**
 * cms.properties stores the same gallery on images, photo_urls, and vrm_images.
 * The public site unions those columns, so a removal or reorder has to write
 * every alias. An explicit empty array is a curated empty gallery, not "missing".
 */

export const CMS_GALLERY_FIELDS = ["images", "photo_urls", "vrm_images"];

function hasOwn(obj, key) {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
}

export function parseGalleryUrls(value) {
  if (value == null || value === "") return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        return parseGalleryUrls(JSON.parse(trimmed));
      } catch {
        return [trimmed];
      }
    }
    return [trimmed];
  }
  if (!Array.isArray(value)) return null;
  const out = [];
  const seen = new Set();
  for (const item of value) {
    let url = "";
    if (typeof item === "string") url = item.trim();
    else if (item && typeof item === "object") {
      url = String(item.url || item.src || item.public_url || item.original_url || "").trim();
    }
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

export function cmsGalleryWasStored(row) {
  if (!row || typeof row !== "object") return false;
  return CMS_GALLERY_FIELDS.some((key) => parseGalleryUrls(row[key]) !== null);
}

/** Prefer images, then photo_urls, then vrm_images. Empty arrays stay empty. */
export function readAuthoritativeGallery(row) {
  if (!row || typeof row !== "object") return [];
  for (const key of CMS_GALLERY_FIELDS) {
    const parsed = parseGalleryUrls(row[key]);
    if (parsed) return parsed;
  }
  return [];
}

export function galleryPatchFromUrls(urls) {
  const gallery = parseGalleryUrls(urls) || [];
  return {
    images: gallery,
    photo_urls: gallery,
    vrm_images: gallery,
    property_image: gallery[0] || null,
    photo_count: String(gallery.length),
  };
}

/** Copy a written gallery onto every alias so leftover columns cannot revive photos. */
export function expandCmsPropertyGalleryAliases(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const next = { ...data };
  const wroteGallery = CMS_GALLERY_FIELDS.some((key) => hasOwn(next, key));
  if (!wroteGallery) return next;
  const gallery =
    parseGalleryUrls(next.images) ||
    parseGalleryUrls(next.photo_urls) ||
    parseGalleryUrls(next.vrm_images) ||
    [];
  return { ...next, ...galleryPatchFromUrls(gallery) };
}

/**
 * Display helper. Once a gallery has been saved, show that list only.
 * Seed from fallbacks / metadata only when nothing has been stored yet.
 */
export function displayGalleryUrls({ saved, fallbacks = [], metadataUrls = [] } = {}) {
  const savedUrls = parseGalleryUrls(saved);
  if (savedUrls) return savedUrls;
  const seeded = [];
  const seen = new Set();
  for (const url of [...(fallbacks || []), ...(metadataUrls || [])]) {
    const value = String(url || "").trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    seeded.push(value);
  }
  return seeded;
}
