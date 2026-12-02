/**
 * Normalize propdescription / internal_notes into a structured object.
 * Neon jsonb may already be an object; legacy rows may store a JSON string.
 */
export function parsePropDescription(raw) {
  if (!raw) return null;
  if (typeof raw === "object" && !Array.isArray(raw)) return raw;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    /* not JSON */
  }
  return null;
}

/** Guest-facing listing fields from propdescription (matches the100collection.com). */
export function listingDetailsFromPropDescription(raw) {
  const notes = parsePropDescription(raw) || {};
  const bedrooms = Array.isArray(notes.sleepingArrangements?.bedrooms)
    ? notes.sleepingArrangements.bedrooms
    : [];
  return {
    notes,
    bedrooms,
    generalAmenities: Array.isArray(notes.generalAmenities) ? notes.generalAmenities : [],
    indoorLiving: Array.isArray(notes.indoorLiving) ? notes.indoorLiving : [],
    outdoorLiving: Array.isArray(notes.outdoorLiving) ? notes.outdoorLiving : [],
    kitchenDining: Array.isArray(notes.kitchenDining) ? notes.kitchenDining : [],
  };
}
