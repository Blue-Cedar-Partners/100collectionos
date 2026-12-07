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
  const sleeping = notes.sleepingArrangements;
  const bedrooms = Array.isArray(sleeping)
    ? sleeping
    : Array.isArray(sleeping?.bedrooms)
      ? sleeping.bedrooms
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

const AMENITY_CANONICAL = {
  wifi: "Fast WiFi",
  "wi-fi": "Fast WiFi",
  "fast wifi": "Fast WiFi",
  internet: "Fast WiFi",
  "air conditioning": "Air Conditioning",
  "a/c": "Air Conditioning",
  ac: "Air Conditioning",
  "pet friendly": "Pet Friendly",
  "pets allowed": "Pet Friendly",
  "pets welcome": "Pet Friendly",
  "private pool": "Private Pool",
  pool: "Private Pool",
  "hot tub": "Hot Tub",
  jacuzzi: "Hot Tub",
  "chef's kitchen": "Chef's Kitchen",
  "chefs kitchen": "Chef's Kitchen",
  "ocean view": "Ocean View",
  "mountain view": "Mountain View",
  "private beach": "Private Beach",
  "home theater": "Home Theater",
  gym: "Gym",
  sauna: "Sauna",
  "tennis court": "Tennis Court",
  "game room": "Game Room",
  "ev charger": "EV Charger",
  "ev charging": "EV Charger",
  fireplace: "Fireplace",
  bbq: "BBQ",
  "outdoor dining": "Outdoor Dining",
  concierge: "Concierge",
  elevator: "Elevator",
};

function titleCaseAmenity(value) {
  return String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function canonicalizeAmenity(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const mapped = AMENITY_CANONICAL[raw.toLowerCase()];
  return mapped || titleCaseAmenity(raw);
}

/**
 * Amenities for the Property Detail editor: prefer explicit amenities[],
 * otherwise fall back to guest-facing propdescription lists.
 */
export function resolvePropertyAmenities(property) {
  const explicit = Array.isArray(property?.amenities)
    ? property.amenities.map((a) => String(a || "").trim()).filter(Boolean)
    : [];
  if (explicit.length) {
    return dedupeAmenities(explicit.map(canonicalizeAmenity));
  }

  const listing = listingDetailsFromPropDescription(
    property?.propdescription ?? property?.internal_notes
  );
  return dedupeAmenities(
    [
      ...listing.generalAmenities,
      ...listing.indoorLiving,
      ...listing.outdoorLiving,
      ...listing.kitchenDining,
    ].map(canonicalizeAmenity)
  );
}

function dedupeAmenities(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = String(item || "").toLowerCase().trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}
