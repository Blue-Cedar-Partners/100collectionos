/**
 * Stored vs scraped bedroom/bath/sleep counts for the property editor.
 * Scraped propdescription values must never be shown as if they were saved.
 */

export function isBlankStoredCount(value) {
  return value == null || value === "";
}

/** Display string for a stored count, including 0. Blank/unset stays null. */
export function storedCountDisplay(value) {
  if (isBlankStoredCount(value)) return null;
  return String(value);
}

function finiteCountOrNull(value) {
  if (isBlankStoredCount(value)) return null;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse an EditableField number save.
 * "" / null clears to null. "0" / 0 stays 0. Invalid input is rejected
 * so it cannot be written as 0 or NaN.
 */
export function parseCountFieldSave(value) {
  if (value == null) return { ok: true, value: null };
  if (typeof value === "string" && value.trim() === "") return { ok: true, value: null };
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(n)) return { ok: false, value: null };
  return { ok: true, value: n };
}

/**
 * Read the CMS-stored count when a cms.properties row exists.
 * A null CMS column stays unset even if Base44 or scraped notes have a value.
 */
export function cmsStoredCount(cmsRow, property, field, aliases = []) {
  const source = cmsRow || property || null;
  if (!source) return null;
  for (const key of [field, ...aliases]) {
    if (!isBlankStoredCount(source[key])) return source[key];
  }
  return null;
}

/** Counts that may exist on scraped propdescription / internal_notes JSON. */
export function scrapedCountsFromNotes(parsedNotes) {
  if (!parsedNotes || typeof parsedNotes !== "object" || Array.isArray(parsedNotes)) {
    return { bedrooms: null, bathrooms: null, half_bathrooms: null, sleeps: null };
  }

  const bathroomsRaw = parsedNotes.bathrooms;
  const bathrooms =
    bathroomsRaw && typeof bathroomsRaw === "object" && !Array.isArray(bathroomsRaw)
      ? bathroomsRaw.count
      : bathroomsRaw;

  return {
    bedrooms: finiteCountOrNull(parsedNotes?.sleepingArrangements?.total?.bedrooms),
    bathrooms: finiteCountOrNull(bathrooms),
    half_bathrooms: finiteCountOrNull(
      (bathroomsRaw && typeof bathroomsRaw === "object" ? bathroomsRaw.half : null) ??
        parsedNotes.half_bathrooms
    ),
    sleeps: finiteCountOrNull(parsedNotes?.overview?.sleeps ?? parsedNotes.sleeps),
  };
}

export function scrapedCountHint(stored, scraped) {
  if (!isBlankStoredCount(stored)) return null;
  return finiteCountOrNull(scraped);
}
