import { getNeonPool, json } from "./neon-db.js";
import { geocodeAddressString } from "./geocode-address.js";
import {
  asPlainObject,
  isEmptyValue,
  mergePropDescription,
  mergePropDescriptionFillMissing,
  reviewsForSync,
} from "../src/lib/enrichedPropertyContent.js";
import {
  normalizeListingUrl,
  pickMatchingPropertyRow,
} from "../src/lib/propertyIdentity.js";

/**
 * Partner-facing direct property content update (no approval queue).
 * Writes Neon cms.properties (portal SoT) + base44.property.
 * Still mirrors supabase.propertiesbase44 while public site migrates off it.
 */
export async function handleUpdatePropertyContent(req: any, res: any, body: any = {}) {
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });

  const { basePropertyId, supabaseRowId, supabaseUrl, fields } = body || {};
  if (!fields || typeof fields !== "object") {
    return json(res, 400, { error: "fields object required" });
  }

  const {
    short_summary,
    description,
    why_100_collection,
    unique_features,
    amenities,
    filtered_amenities,
    propdescription,
    pet_friendly,
    pet_policy_url,
    bedrooms,
    bathrooms,
    half_bathrooms,
    sleeps,
    property_type,
    address,
    location_full,
    best_fit_guest,
    design_style_notes,
    headline,
    seo_title,
    seo_description,
    latitude: latIn,
    longitude: lonIn,
  } = fields;

  const petFriendlyProvided = Object.prototype.hasOwnProperty.call(fields, "pet_friendly");
  const petFriendlyBool = (() => {
    if (!petFriendlyProvided) return undefined;
    if (pet_friendly === true || pet_friendly === 1) return true;
    if (pet_friendly === false || pet_friendly === 0 || pet_friendly == null) return false;
    const s = String(pet_friendly).trim().toLowerCase();
    if (["true", "1", "yes", "y"].includes(s)) return true;
    if (["false", "0", "no", "n", ""].includes(s)) return false;
    return Boolean(pet_friendly);
  })();

  const descriptionPatch = asPlainObject(propdescription);
  const reviewsProvided = Object.prototype.hasOwnProperty.call(fields, "reviews");
  const reviewsWrite = reviewsProvided ? reviewsForSync({ reviews: fields.reviews }) : undefined;
  const fillMissing = body?.fillMissing === true || body?.fill_missing === true;
  const mergeDescription = fillMissing ? mergePropDescriptionFillMissing : mergePropDescription;

  const results: Record<string, boolean | string | null> = {
    cms: false,
    base44: false,
    supabase: false,
    geocoded: false,
    geocode_provider: null,
  };
  let latitude = latIn !== undefined ? (latIn === "" || latIn == null ? null : Number(latIn)) : undefined;
  let longitude = lonIn !== undefined ? (lonIn === "" || lonIn == null ? null : Number(lonIn)) : undefined;

  // Geocode when address is provided and coords weren't explicitly sent
  // (Nominatim first, Mapbox fallback — see geocodeAddressString)
  if (address !== undefined && String(address || "").trim()) {
    if (latitude === undefined && longitude === undefined) {
      const coords = await geocodeAddressString(String(address).trim());
      if (coords) {
        latitude = coords.latitude;
        longitude = coords.longitude;
        results.geocoded = true;
        results.geocode_provider = coords.provider;
      } else {
        latitude = null;
        longitude = null;
      }
    }
  } else if (address !== undefined && !String(address || "").trim()) {
    latitude = null;
    longitude = null;
  }

  const pool = getNeonPool();

  let baseRow: Record<string, any> | null = null;
  if (basePropertyId) {
    const { rows } = await pool.query(`SELECT data FROM base44.property WHERE id = $1`, [
      String(basePropertyId),
    ]);
    baseRow = rows[0]?.data && typeof rows[0].data === "object" ? rows[0].data : null;
  }

  const contentIds = [
    basePropertyId ? String(basePropertyId) : "",
    basePropertyId ? `base44:${basePropertyId}` : "",
    supabaseRowId ? String(supabaseRowId) : "",
    supabaseRowId ? `supabase:${supabaseRowId}` : "",
  ].filter(Boolean);
  let cmsRow: Record<string, any> | null = null;
  if (contentIds.length) {
    const { rows } = await pool.query(
      `SELECT id, base44_property_id, supabase_property_id, name, property_name,
              listing_url, vrm_url, url, propdescription, reviews, text, description
       FROM cms.properties
       WHERE id = ANY($1::text[])
          OR base44_property_id = ANY($1::text[])
          OR supabase_property_id = ANY($1::text[])`,
      [contentIds]
    );
    cmsRow =
      pickMatchingPropertyRow(rows, {
        base44Id: basePropertyId,
        supabaseId: supabaseRowId,
        property_name: baseRow?.property_name,
        listing_url: supabaseUrl || baseRow?.listing_url || baseRow?.vrm_url,
      }) || rows[0] || null;
  }
  if (!cmsRow && supabaseUrl) {
    const lookupUrl = String(supabaseUrl);
    const normalized = normalizeListingUrl(lookupUrl) || lookupUrl;
    const { rows } = await pool.query(
      `SELECT id, base44_property_id, supabase_property_id, name, property_name,
              listing_url, vrm_url, url, propdescription, reviews, text, description
       FROM cms.properties
       WHERE url IN ($1, $2) OR vrm_url IN ($1, $2) OR listing_url IN ($1, $2)`,
      [lookupUrl, normalized]
    );
    cmsRow = pickMatchingPropertyRow(rows, {
      base44Id: basePropertyId,
      supabaseId: supabaseRowId,
      property_name: baseRow?.property_name,
      listing_url: lookupUrl,
      vrm_url: lookupUrl,
    });
  }

  let writeDescription = description !== undefined;
  if (fillMissing && writeDescription) {
    const existingText = [baseRow?.text, baseRow?.description, cmsRow?.text, cmsRow?.description].find(
      (value) => !isEmptyValue(value)
    );
    if (existingText !== undefined) writeDescription = false;
  }
  let writeAmenities = amenities !== undefined;
  if (fillMissing && writeAmenities) {
    const existingAmenities = !isEmptyValue(baseRow?.amenities) ? baseRow?.amenities : cmsRow?.amenities;
    if (!isEmptyValue(existingAmenities)) writeAmenities = false;
  }

  const baseMerged = descriptionPatch
    ? mergeDescription(
        asPlainObject(baseRow?.propdescription) || asPlainObject(baseRow?.internal_notes) || {},
        descriptionPatch
      )
    : undefined;
  const cmsMerged = descriptionPatch
    ? mergeDescription(asPlainObject(cmsRow?.propdescription) || {}, descriptionPatch)
    : undefined;

  let sbStored: Record<string, any> | null = null;
  if (descriptionPatch || reviewsProvided) {
    const sbIdGuess = String(supabaseRowId || baseRow?.supabase_property_id || "");
    const urlGuess = String(supabaseUrl || baseRow?.listing_url || baseRow?.vrm_url || "");
    if (sbIdGuess || urlGuess) {
      const { rows } = await pool.query(
        `SELECT id, row_id, source_id, name, url, vrm_url, propdescription, reviews
         FROM supabase.propertiesbase44
         WHERE ($1::text <> '' AND (id::text = $1 OR row_id::text = $1))
            OR ($2::text <> '' AND (vrm_url = $2 OR url = $2))`,
        [sbIdGuess, urlGuess]
      );
      sbStored =
        pickMatchingPropertyRow(rows, {
          base44Id: basePropertyId,
          supabaseId: sbIdGuess,
          property_name: baseRow?.property_name,
          listing_url: urlGuess,
          vrm_url: urlGuess,
        }) || null;
    }
  }
  const sbMerged = descriptionPatch
    ? mergeDescription(asPlainObject(sbStored?.propdescription) || {}, descriptionPatch)
    : undefined;

  let reviewsForStores = reviewsWrite;
  if (fillMissing && reviewsForStores) {
    const existingReviews =
      reviewsForSync({ reviews: baseRow?.reviews ?? null }) ||
      reviewsForSync({ reviews: cmsRow?.reviews ?? null }) ||
      reviewsForSync({ reviews: sbStored?.reviews ?? null });
    if (existingReviews) reviewsForStores = undefined;
  }

  // 1. Update Neon base44.property
  if (basePropertyId) {
    const patch: Record<string, unknown> = {};
    if (short_summary !== undefined) {
      patch.short_summary = short_summary;
      patch.excerpt = short_summary;
    }
    if (writeDescription) {
      patch.description = description;
      patch.text = description;
    }
    if (why_100_collection !== undefined) {
      patch.why_100_collection = why_100_collection;
      patch.why_onehundred = why_100_collection;
    }
    if (unique_features !== undefined) {
      patch.unique_features = unique_features;
      patch.unique_feature = unique_features;
    }
    if (writeAmenities) patch.amenities = Array.isArray(amenities) ? amenities : [];
    if (reviewsForStores) patch.reviews = reviewsForStores;
    if (filtered_amenities !== undefined) {
      patch.filtered_amenities = Array.isArray(filtered_amenities) ? filtered_amenities : [];
    }
    if (petFriendlyProvided) {
      patch.pet_friendly = petFriendlyBool;
      if (Array.isArray(patch.filtered_amenities)) {
        const keys = patch.filtered_amenities.map(String);
        patch.filtered_amenities = petFriendlyBool
          ? Array.from(new Set([...keys, "pet_friendly"]))
          : keys.filter((k) => k !== "pet_friendly");
      }
    }
    if (baseMerged) {
      // Edited keys are merged into the row loaded above. internal_notes is a
      // separate staff-note field and is not replaced with this object.
      patch.propdescription = baseMerged;
    }
    if (pet_policy_url !== undefined) patch.pet_policy_url = pet_policy_url || null;
    if (bedrooms !== undefined) patch.bedrooms = bedrooms === "" ? null : Number(bedrooms);
    if (bathrooms !== undefined) patch.bathrooms = bathrooms === "" ? null : Number(bathrooms);
    if (half_bathrooms !== undefined) {
      patch.half_bathrooms = half_bathrooms === "" ? null : Number(half_bathrooms);
    }
    if (sleeps !== undefined) patch.sleeps = sleeps === "" ? null : Number(sleeps);
    if (property_type !== undefined) patch.property_type = property_type;
    if (address !== undefined) patch.address = address || null;
    if (location_full !== undefined) patch.location_full = location_full || null;
    if (best_fit_guest !== undefined) patch.best_fit_guest = best_fit_guest;
    if (design_style_notes !== undefined) patch.design_style_notes = design_style_notes;
    if (headline !== undefined) patch.headline = headline;
    if (seo_title !== undefined) patch.seo_title = seo_title || null;
    if (seo_description !== undefined) patch.seo_description = seo_description || null;
    if (latitude !== undefined) patch.latitude = latitude;
    if (longitude !== undefined) patch.longitude = longitude;
    patch.updated_date = new Date().toISOString();

    if (Object.keys(patch).length > 1) {
      const { rowCount } = await pool.query(
        `UPDATE base44.property
         SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb
         WHERE id = $1`,
        [String(basePropertyId), JSON.stringify(patch)]
      );
      results.base44 = (rowCount || 0) > 0;
    }
  }

  // 2. Update Neon supabase.propertiesbase44 (+ remote)
  const sbClean: Record<string, unknown> = {};
  if (short_summary !== undefined) sbClean.excerpt = short_summary;
  if (writeDescription) sbClean.text = description;
  if (why_100_collection !== undefined) sbClean.why_onehundred = why_100_collection;
  if (unique_features !== undefined) sbClean.unique_feature = unique_features;
  if (writeAmenities) {
    const arr = Array.isArray(amenities) ? amenities : [];
    // Neon columns are jsonb — bind as JSON text with ::jsonb cast below
    sbClean.categories = JSON.stringify(arr);
    sbClean.prop_categories = JSON.stringify(arr);
  }
  if (filtered_amenities !== undefined) {
    const arr = Array.isArray(filtered_amenities) ? filtered_amenities : [];
    sbClean.filtered_amenities = JSON.stringify(arr);
  }
  if (petFriendlyProvided) {
    sbClean.pet_friendly = petFriendlyBool ? "true" : "false";
    if (sbClean.filtered_amenities !== undefined) {
      try {
        const keys = JSON.parse(String(sbClean.filtered_amenities));
        const list = Array.isArray(keys) ? keys.map(String) : [];
        sbClean.filtered_amenities = JSON.stringify(
          petFriendlyBool
            ? Array.from(new Set([...list, "pet_friendly"]))
            : list.filter((k) => k !== "pet_friendly")
        );
      } catch {
        /* keep prior filtered_amenities JSON */
      }
    }
  }
  if (sbMerged) sbClean.propdescription = JSON.stringify(sbMerged);
  if (reviewsForStores) sbClean.reviews = JSON.stringify(reviewsForStores);
  if (pet_policy_url !== undefined) sbClean.pet_policy_url = pet_policy_url || null;
  // bedrooms / bathrooms / occupancy are text columns on propertiesbase44
  if (bedrooms !== undefined) {
    sbClean.bedrooms = bedrooms === "" || bedrooms == null ? null : String(bedrooms);
  }
  if (bathrooms !== undefined) {
    sbClean.bathrooms = bathrooms === "" || bathrooms == null ? null : String(bathrooms);
  }
  if (half_bathrooms !== undefined) {
    sbClean.half_bathrooms =
      half_bathrooms === "" || half_bathrooms == null ? null : String(half_bathrooms);
  }
  if (sleeps !== undefined) {
    sbClean.occupancy = sleeps === "" || sleeps == null ? null : String(sleeps);
  }
  if (property_type !== undefined) sbClean.house_type = property_type;
  if (address !== undefined) sbClean.address = address || null;
  if (location_full !== undefined) sbClean.destination = location_full || null;
  if (best_fit_guest !== undefined) sbClean.best_fit_guest = best_fit_guest;
  if (design_style_notes !== undefined) sbClean.design_style_notes = design_style_notes;
  if (headline !== undefined) sbClean.headline = headline;
  if (seo_title !== undefined) sbClean.seo_title = seo_title || null;
  if (seo_description !== undefined) sbClean.seo_description = seo_description || null;
  if (latitude !== undefined) sbClean.latitude = latitude;
  if (longitude !== undefined) sbClean.longitude = longitude;

  let resolvedListingUrl = String(supabaseUrl || "").trim();

  if (Object.keys(sbClean).length > 0 && (supabaseRowId || resolvedListingUrl || basePropertyId)) {
    let sbId = supabaseRowId ? String(supabaseRowId) : "";

    // Resolve supabase id from Base44 property if needed
    if (!sbId && basePropertyId) {
      const { rows } = await pool.query(
        `SELECT data->>'supabase_property_id' AS sb_id,
                data->>'listing_url' AS listing_url,
                data->>'vrm_url' AS vrm_url
         FROM base44.property WHERE id = $1`,
        [String(basePropertyId)]
      );
      sbId = rows[0]?.sb_id && rows[0].sb_id !== "null" ? rows[0].sb_id : "";
      if (!resolvedListingUrl) {
        resolvedListingUrl = rows[0]?.listing_url || rows[0]?.vrm_url || "";
      }
    }

    const sbKeys = Object.keys(sbClean);
    const setClauses = sbKeys
      .map((k, i) => {
        const param = `$${i + 2}`;
        return JSONB_SB_FIELDS.has(k)
          ? `${quoteIdentSafe(k)} = ${param}::jsonb`
          : `${quoteIdentSafe(k)} = ${param}`;
      })
      .join(", ");
    const values = Object.values(sbClean);

    if (sbId) {
      const { rowCount } = await pool.query(
        `UPDATE supabase.propertiesbase44
         SET ${setClauses}
         WHERE id::text = $1 OR row_id::text = $1`,
        [sbId, ...values]
      );
      results.supabase = (rowCount || 0) > 0;
    }

    const url = resolvedListingUrl.trim();
    if (!results.supabase && url) {
      const norm = normalizeListingUrl(url) || url;
      const { rows: urlRows } = await pool.query(
        `SELECT id, row_id, source_id, name, url, vrm_url
         FROM supabase.propertiesbase44
         WHERE vrm_url IN ($1, $2) OR url IN ($1, $2)`,
        [url, norm]
      );
      const matched = pickMatchingPropertyRow(urlRows, {
        base44Id: basePropertyId,
        supabaseId: sbId,
        property_name: baseRow?.property_name,
        listing_url: url,
        vrm_url: url,
      });
      if (matched?.id) {
        const { rowCount } = await pool.query(
          `UPDATE supabase.propertiesbase44
           SET ${setClauses}
           WHERE id = $1`,
          [matched.id, ...values]
        );
        results.supabase = (rowCount || 0) > 0;
      }
    }
  }

  // 3. Update Neon cms.properties (portal source of truth)
  const cmsPatch: Record<string, unknown> = {};
  if (short_summary !== undefined) {
    cmsPatch.short_summary = short_summary;
    cmsPatch.excerpt = short_summary;
  }
  if (writeDescription) {
    cmsPatch.description = description;
    cmsPatch.text = description;
  }
  if (why_100_collection !== undefined) {
    cmsPatch.why_100_collection = why_100_collection;
    cmsPatch.why_onehundred = why_100_collection;
  }
  if (unique_features !== undefined) {
    cmsPatch.unique_features = unique_features;
    cmsPatch.unique_feature = unique_features;
  }
  if (writeAmenities) {
    cmsPatch.amenities = JSON.stringify(Array.isArray(amenities) ? amenities : []);
  }
  if (filtered_amenities !== undefined) {
    cmsPatch.filtered_amenities = JSON.stringify(
      Array.isArray(filtered_amenities) ? filtered_amenities : []
    );
  }
  if (petFriendlyProvided) {
    cmsPatch.pet_friendly = petFriendlyBool ? "true" : "false";
    if (cmsPatch.filtered_amenities !== undefined) {
      try {
        const keys = JSON.parse(String(cmsPatch.filtered_amenities));
        const list = Array.isArray(keys) ? keys.map(String) : [];
        cmsPatch.filtered_amenities = JSON.stringify(
          petFriendlyBool
            ? Array.from(new Set([...list, "pet_friendly"]))
            : list.filter((k) => k !== "pet_friendly")
        );
      } catch {
        /* keep prior filtered_amenities JSON */
      }
    } else if (petFriendlyBool === false) {
      // Still clear pet_friendly even when filtered_amenities wasn't sent.
      cmsPatch.pet_friendly = "false";
    }
  }
  if (cmsMerged) cmsPatch.propdescription = JSON.stringify(cmsMerged);
  if (reviewsForStores) cmsPatch.reviews = JSON.stringify(reviewsForStores);
  if (pet_policy_url !== undefined) cmsPatch.pet_policy_url = pet_policy_url || null;
  if (bedrooms !== undefined) {
    cmsPatch.bedrooms = bedrooms === "" || bedrooms == null ? null : String(bedrooms);
  }
  if (bathrooms !== undefined) {
    cmsPatch.bathrooms = bathrooms === "" || bathrooms == null ? null : String(bathrooms);
  }
  if (half_bathrooms !== undefined) {
    cmsPatch.half_bathrooms =
      half_bathrooms === "" || half_bathrooms == null ? null : String(half_bathrooms);
  }
  if (sleeps !== undefined) {
    const s = sleeps === "" || sleeps == null ? null : String(sleeps);
    cmsPatch.sleeps = s;
    cmsPatch.occupancy = s;
  }
  if (property_type !== undefined) {
    cmsPatch.property_type = property_type;
    cmsPatch.house_type = property_type;
  }
  if (address !== undefined) cmsPatch.address = address || null;
  if (location_full !== undefined) {
    cmsPatch.location_full = location_full || null;
    // Destination editor stores the market name in location_full — keep CMS
    // market/destination aligned so public pages pick up the change.
    cmsPatch.market = location_full || null;
    cmsPatch.destination = location_full || null;
  }
  if (best_fit_guest !== undefined) cmsPatch.best_fit_guest = best_fit_guest;
  if (design_style_notes !== undefined) cmsPatch.design_style_notes = design_style_notes;
  if (headline !== undefined) cmsPatch.headline = headline;
  if (seo_title !== undefined) cmsPatch.seo_title = seo_title || null;
  if (seo_description !== undefined) cmsPatch.seo_description = seo_description || null;
  if (latitude !== undefined) cmsPatch.latitude = latitude;
  if (longitude !== undefined) cmsPatch.longitude = longitude;
  cmsPatch.updated_at = new Date().toISOString();
  cmsPatch.synced_at = new Date().toISOString();

  if (Object.keys(cmsPatch).length > 2) {
    const cmsKeys = Object.keys(cmsPatch);
    const jsonCols = new Set(["amenities", "filtered_amenities", "propdescription", "reviews"]);
    const setClauses = cmsKeys
      .map((k, i) =>
        jsonCols.has(k) ? `${quoteIdentSafe(k)} = $${i + 2}::jsonb` : `${quoteIdentSafe(k)} = $${i + 2}`
      )
      .join(", ");
    const values = Object.values(cmsPatch);
    const ids = [
      basePropertyId ? String(basePropertyId) : "",
      basePropertyId ? `base44:${basePropertyId}` : "",
      supabaseRowId ? String(supabaseRowId) : "",
      supabaseRowId ? `supabase:${supabaseRowId}` : "",
    ].filter(Boolean);

    if (ids.length) {
      const { rowCount } = await pool.query(
        `UPDATE cms.properties
         SET ${setClauses}
         WHERE id = ANY($1::text[])
            OR base44_property_id = ANY($1::text[])
            OR supabase_property_id = ANY($1::text[])`,
        [ids, ...values]
      );
      results.cms = (rowCount || 0) > 0;
    }

    if (!results.cms && resolvedListingUrl) {
      const lookupUrl = resolvedListingUrl.trim();
      const normalized = normalizeListingUrl(lookupUrl) || lookupUrl;
      const { rows: urlRows } = await pool.query(
        `SELECT id, base44_property_id, supabase_property_id, name, property_name,
                listing_url, vrm_url, url
         FROM cms.properties
         WHERE url IN ($1, $2) OR vrm_url IN ($1, $2) OR listing_url IN ($1, $2)`,
        [lookupUrl, normalized]
      );
      const matched = pickMatchingPropertyRow(urlRows, {
        base44Id: basePropertyId,
        supabaseId: supabaseRowId,
        property_name: baseRow?.property_name,
        listing_url: lookupUrl,
        vrm_url: lookupUrl,
      });
      if (matched?.id) {
        const { rowCount } = await pool.query(
          `UPDATE cms.properties SET ${setClauses} WHERE id = $1`,
          [matched.id, ...values]
        );
        results.cms = (rowCount || 0) > 0;
      }
    }
  }

  if (!results.cms && !results.base44 && !results.supabase) {
    return json(res, 400, {
      error:
        "No property record could be updated. Ensure a Base44 property ID or listing URL is provided.",
    });
  }

  return json(res, 200, {
    success: true,
    results,
    latitude: latitude ?? null,
    longitude: longitude ?? null,
  });
}

const JSONB_SB_FIELDS = new Set([
  "categories",
  "prop_categories",
  "filtered_amenities",
  "propdescription",
  "reviews",
]);

function quoteIdentSafe(name: string) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
    throw new Error(`Invalid column: ${name}`);
  }
  return `"${name}"`;
}
