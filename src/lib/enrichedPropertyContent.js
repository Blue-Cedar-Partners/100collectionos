/**
 * Enriched listing content stored on propdescription, plus reviews.
 * Save/sync helpers deep-merge edited keys and never let a plain
 * internal_notes string or an empty reviews array replace stored content.
 */

export function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Object, or a JSON string that parses to an object. Arrays and prose are not objects. */
export function asPlainObject(value) {
  if (isPlainObject(value)) return value;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "[object Object]" || trimmed[0] !== "{") return null;
  try {
    const parsed = JSON.parse(trimmed);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function isEmptyValue(value) {
  if (value == null) return true;
  if (typeof value === "string") return value.trim() === "" || value.trim() === "[object Object]";
  if (Array.isArray(value)) return value.length === 0;
  if (isPlainObject(value)) return Object.keys(value).length === 0;
  return false;
}

export function stringList(value) {
  const raw = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/\n|,/)
      : [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const text = String(item ?? "")
      .replace(/^\s*[•\-]\s*/, "")
      .trim();
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

function optionalNumber(value) {
  if (value == null || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

export function sleepingRoomsFrom(value) {
  const list = Array.isArray(value)
    ? value
    : isPlainObject(value) && Array.isArray(value.bedrooms)
      ? value.bedrooms
      : [];
  return list.map((room) => ({
    ...(isPlainObject(room) ? room : {}),
    name: String(room?.name || "").trim(),
    beds: stringList(room?.beds),
    bath: String(room?.bath || "").trim(),
  }));
}

function matchPrevious(previous, item, index, matchKey) {
  if (!Array.isArray(previous)) return null;
  if (matchKey) {
    const key = String(item?.[matchKey] || "").trim().toLowerCase();
    if (key) {
      const found = previous.find(
        (entry) => String(entry?.[matchKey] || "").trim().toLowerCase() === key
      );
      if (found) return found;
    }
  }
  return previous[index] && isPlainObject(previous[index]) ? previous[index] : null;
}

function mergeObjectList(existing, incoming, matchKey) {
  const previous = Array.isArray(existing) ? existing : [];
  return incoming.map((item, index) => {
    const prev = matchPrevious(previous, item, index, matchKey);
    if (prev && isPlainObject(item)) return { ...prev, ...item };
    return item;
  });
}

export function mergeSleepingArrangements(existing, incoming) {
  const previousRooms = sleepingRoomsFrom(existing);
  const incomingRooms = Array.isArray(incoming)
    ? incoming
    : isPlainObject(incoming) && Array.isArray(incoming.bedrooms)
      ? incoming.bedrooms
      : null;
  if (!incomingRooms) {
    if (isPlainObject(existing) && isPlainObject(incoming)) return { ...existing, ...incoming };
    return incoming;
  }
  return incomingRooms.map((room, index) => {
    const prev = matchPrevious(previousRooms, room, index, "name") || {};
    const next = isPlainObject(room) ? room : {};
    const merged = {
      ...prev,
      ...next,
      name: String(next.name ?? prev.name ?? "").trim(),
      beds: stringList(next.beds ?? prev.beds),
    };
    const bath = String(next.bath ?? prev.bath ?? "").trim();
    if (bath) merged.bath = bath;
    else delete merged.bath;
    return merged;
  });
}

function cleanReviewSummary(value) {
  const src = isPlainObject(value) ? value : {};
  const out = {};
  const rating = optionalNumber(src.value);
  const count = optionalNumber(src.count);
  if (rating != null) out.value = rating;
  if (count != null) out.count = count;
  const source = String(src.source || "").trim();
  const sourceUrl = String(src.source_url || src.sourceUrl || "").trim();
  if (source) out.source = source;
  if (sourceUrl) out.source_url = sourceUrl;
  return out;
}

/**
 * Deep-merge a partial propdescription patch into the stored object.
 * Keys absent from the patch are left untouched. Edited lists replace
 * their own key, while unknown fields on each item are kept.
 */
export function mergePropDescription(existing, patch) {
  const base = asPlainObject(existing) || {};
  const incoming = asPlainObject(patch);
  if (!incoming) return { ...base };

  const out = { ...base };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    if (key === "sleepingArrangements") {
      out.sleepingArrangements = mergeSleepingArrangements(base.sleepingArrangements, value);
      continue;
    }
    if (key === "reviewSummary" && isPlainObject(value)) {
      const prev = isPlainObject(base.reviewSummary) ? base.reviewSummary : {};
      const cleaned = cleanReviewSummary(value);
      out.reviewSummary = { ...prev, ...cleaned };
      continue;
    }
    if (key === "nearby" && Array.isArray(value)) {
      out.nearby = mergeObjectList(Array.isArray(base.nearby) ? base.nearby : [], value, "name").map(
        (item) => {
          const next = { ...(isPlainObject(item) ? item : {}) };
          next.name = String(next.name || "").trim();
          const walk = optionalNumber(next.walk_min);
          const drive = optionalNumber(next.drive_min);
          if (walk == null) delete next.walk_min;
          else next.walk_min = walk;
          if (drive == null) delete next.drive_min;
          else next.drive_min = drive;
          return next;
        }
      );
      continue;
    }
    if (key === "faq" && Array.isArray(value)) {
      out.faq = mergeObjectList(Array.isArray(base.faq) ? base.faq : [], value, "q").map((item) => ({
        ...(isPlainObject(item) ? item : {}),
        q: String(item?.q || "").trim(),
        a: String(item?.a || "").trim(),
      }));
      continue;
    }
    if (
      (key === "generalAmenities" ||
        key === "indoorLiving" ||
        key === "outdoorLiving" ||
        key === "kitchenDining") &&
      (Array.isArray(value) || typeof value === "string")
    ) {
      out[key] = stringList(value);
      continue;
    }
    out[key] = value;
  }
  return out;
}

/** Fill only empty propdescription keys. Non-empty stored keys win. */
export function mergePropDescriptionFillMissing(existing, incoming) {
  const base = asPlainObject(existing) || {};
  const inc = asPlainObject(incoming);
  if (!inc) return { ...base };
  const out = { ...base };
  for (const [key, value] of Object.entries(inc)) {
    if (isEmptyValue(value)) continue;
    if (isEmptyValue(out[key])) {
      out[key] = value;
      continue;
    }
    if (key === "reviewSummary" && isPlainObject(out[key]) && isPlainObject(value)) {
      const filled = { ...out[key] };
      for (const [child, childValue] of Object.entries(value)) {
        if (isEmptyValue(filled[child]) && !isEmptyValue(childValue)) filled[child] = childValue;
      }
      out[key] = filled;
    }
  }
  return out;
}

const PROTECTED_SCALAR_KEYS = ["amenities", "reviews", "text", "description"];

/**
 * Scraper / import / backfill helper. Non-empty stored amenities, reviews,
 * text, description, and propdescription keys are left in place.
 */
export function applySetIfMissing(existing, incoming) {
  const out = { ...(incoming || {}) };
  if (!existing || typeof existing !== "object") return out;

  for (const key of PROTECTED_SCALAR_KEYS) {
    if (!(key in out)) continue;
    if (!isEmptyValue(existing[key])) out[key] = existing[key];
  }

  const current = asPlainObject(existing.propdescription) || asPlainObject(existing.internal_notes);
  const incomingObj = asPlainObject(out.propdescription) || asPlainObject(out.internal_notes);
  if (current && incomingObj) {
    out.propdescription = mergePropDescriptionFillMissing(current, incomingObj);
  } else if (current) {
    out.propdescription = current;
  }

  if (typeof out.internal_notes === "string" && !asPlainObject(out.internal_notes) && current) {
    // A note string may update internal_notes, never the structured object.
    out.propdescription = out.propdescription || current;
  }
  return out;
}

export function parseReviewList(value) {
  let raw = value;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      raw = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!isPlainObject(item)) return null;
      const rating = Number(item.rating);
      const text = String(item.text || "").trim();
      if (!text || !Number.isFinite(rating)) return null;
      const out = { ...item, rating, text };
      const date = String(item.date || "").trim();
      const source = String(item.source || "").trim();
      if (date) out.date = date;
      else delete out.date;
      if (source) out.source = source;
      else delete out.source;
      return out;
    })
    .filter(Boolean);
}

/** Portal reviews to copy. Missing, null, and empty lists are skipped. */
export function reviewsForSync(source) {
  if (!source || typeof source !== "object") return undefined;
  if (!Object.prototype.hasOwnProperty.call(source, "reviews")) return undefined;
  const list = parseReviewList(source.reviews);
  return list.length ? list : undefined;
}

/**
 * Value to write to cms.properties.propdescription.
 * An object wins. A string in internal_notes never replaces an object.
 * Returns undefined when the column should be left unchanged.
 */
export function resolvePropDescriptionForCms(source, existingCmsValue) {
  const existingObj = asPlainObject(existingCmsValue);
  const portalObj = asPlainObject(source?.propdescription) || asPlainObject(source?.internal_notes);
  if (portalObj) return mergePropDescription(existingObj || {}, portalObj);
  if (existingObj) return undefined;
  const prose =
    (typeof source?.propdescription === "string" && !asPlainObject(source.propdescription)
      ? source.propdescription.trim()
      : "") ||
    (typeof source?.internal_notes === "string" && !asPlainObject(source.internal_notes)
      ? source.internal_notes.trim()
      : "");
  if (!prose || prose === "[object Object]") return undefined;
  return prose;
}

export function readEnrichedContent(property) {
  const notes =
    asPlainObject(property?.propdescription) ||
    asPlainObject(property?.internal_notes) ||
    {};
  const summary = isPlainObject(notes.reviewSummary) ? notes.reviewSummary : {};
  return {
    amenities: stringList(property?.amenities),
    generalAmenities: stringList(notes.generalAmenities),
    indoorLiving: stringList(notes.indoorLiving),
    outdoorLiving: stringList(notes.outdoorLiving),
    kitchenDining: stringList(notes.kitchenDining),
    sleepingRooms: sleepingRoomsFrom(notes.sleepingArrangements).map((room) => ({
      name: room.name,
      beds: room.beds,
      bath: room.bath,
    })),
    sleepingSummary: String(notes.sleepingSummary || ""),
    neighborhood: String(notes.neighborhood || ""),
    nearby: (Array.isArray(notes.nearby) ? notes.nearby : []).map((item) => ({
      name: String(item?.name || ""),
      walk_min: item?.walk_min ?? "",
      drive_min: item?.drive_min ?? "",
    })),
    faq: (Array.isArray(notes.faq) ? notes.faq : []).map((item) => ({
      q: String(item?.q || ""),
      a: String(item?.a || ""),
    })),
    reviews: parseReviewList(property?.reviews).map((item) => ({
      rating: item.rating,
      date: item.date || "",
      text: item.text,
      source: item.source || "",
    })),
    reviewSummary: {
      value: summary.value ?? "",
      count: summary.count ?? "",
      source: String(summary.source || ""),
      source_url: String(summary.source_url || ""),
    },
  };
}

/** Only the keys this form edits. Callers must not spread the rest of propdescription. */
export function buildEnrichedPatch(form) {
  return {
    generalAmenities: stringList(form?.generalAmenities),
    indoorLiving: stringList(form?.indoorLiving),
    outdoorLiving: stringList(form?.outdoorLiving),
    kitchenDining: stringList(form?.kitchenDining),
    sleepingArrangements: (Array.isArray(form?.sleepingRooms) ? form.sleepingRooms : []).map((room) => {
      const next = {
        name: String(room?.name || "").trim(),
        beds: stringList(room?.beds),
        bath: String(room?.bath || "").trim(),
      };
      return next;
    }).filter((room) => room.name || room.beds.length || room.bath),
    sleepingSummary: String(form?.sleepingSummary || "").trim(),
    neighborhood: String(form?.neighborhood || "").trim(),
    nearby: (Array.isArray(form?.nearby) ? form.nearby : [])
      .map((item) => {
        const next = { name: String(item?.name || "").trim() };
        const walk = optionalNumber(item?.walk_min);
        const drive = optionalNumber(item?.drive_min);
        if (walk != null) next.walk_min = walk;
        if (drive != null) next.drive_min = drive;
        return next;
      })
      .filter((item) => item.name || item.walk_min != null || item.drive_min != null),
    faq: (Array.isArray(form?.faq) ? form.faq : [])
      .map((item) => ({
        q: String(item?.q || "").trim(),
        a: String(item?.a || "").trim(),
      }))
      .filter((item) => item.q || item.a),
    reviewSummary: cleanReviewSummary(form?.reviewSummary),
  };
}

/** 5-star reviews with text. Undefined when there is nothing to write. */
export function reviewsToSave(list) {
  const kept = parseReviewList(list).filter((item) => item.rating === 5 && item.text);
  return kept.length ? kept : undefined;
}
