/**
 * Shared PropertySubmission → Property field mapping (Neon server).
 * Mirrors src/lib/propertyMapping.js / base44/shared/propertyMapping.ts.
 */

const VALID_PROPERTY_TYPES = ["villa", "apartment", "house", "condo", "estate", "cabin", "other"];

export function mapPropertyType(submissionType: unknown) {
  if (!submissionType) return "other";
  const lower = String(submissionType).toLowerCase();
  return VALID_PROPERTY_TYPES.includes(lower) ? lower : "other";
}

export function buildPropertyFromSubmission(
  s: Record<string, any>,
  { source = "approval" }: { source?: string } = {}
) {
  const now = new Date().toISOString();
  const prefix = source === "reconciliation" ? "Auto-reconciled" : source === "link" ? "Linked" : "Auto-created";
  return {
    property_name: s.property_name,
    partner_id: s.partner_id || null,
    partner_name: s.partner_name || null,
    listing_url: s.listing_url || null,
    vrm_url: s.listing_url || null,
    property_type: mapPropertyType(s.property_type),
    bedrooms: s.bedrooms ?? null,
    bathrooms: s.bathrooms ?? null,
    half_bathrooms: s.half_bathrooms ?? null,
    sleeps: s.sleeps ?? null,
    address: s.address || s.location_full || null,
    latitude: s.latitude ?? null,
    longitude: s.longitude ?? null,
    market: s.market || null,
    location_city: s.location_city || null,
    location_state: s.location_state || null,
    location_country: s.location_country || null,
    location_full: s.location_full || null,
    short_summary: s.short_summary || null,
    excerpt: s.short_summary || null,
    description: s.description || null,
    text: s.description || null,
    headline: s.headline || null,
    unique_features: s.unique_features || null,
    unique_feature: s.unique_features || null,
    why_100_collection: s.why_100_collection || null,
    best_fit_guest: s.best_fit_guest || null,
    design_style_notes: s.design_style_notes || null,
    amenities: Array.isArray(s.amenities) ? s.amenities : [],
    tags: Array.isArray(s.tags) ? s.tags : [],
    photo_urls: Array.isArray(s.photo_urls) ? s.photo_urls : [],
    status: "active",
    onboarding_status: "complete",
    photography_status: "approved",
    portal_visible: true,
    internal_notes: `${prefix} from PropertySubmission ${s.id} on ${now}. Submission approved by ${s.reviewed_by || "—"} on ${s.approved_date || "—"}.`,
  };
}

export async function insertPropertyAndSyncCms(pool: any, propertyData: Record<string, any>) {
  const { newId } = await import("./neon-db.js");
  const id = propertyData.id || newId();
  const data = { ...propertyData, id };
  const { rows } = await pool.query(
    `INSERT INTO base44.property (id, created_date, updated_date, data)
     VALUES ($1, now(), now(), $2::jsonb)
     RETURNING id, data`,
    [id, JSON.stringify(data)]
  );
  const record = {
    ...(rows[0].data && typeof rows[0].data === "object" ? rows[0].data : {}),
    id: rows[0].id,
  };
  try {
    const { syncPropertyRecordToCms } = await import("./sync-property-to-cms.js");
    await syncPropertyRecordToCms(record, { base44Id: record.id });
  } catch (e: any) {
    console.warn("[property-mapping] cms sync failed:", e?.message || e);
  }
  return record;
}

export async function patchPropertyAndSyncCms(
  pool: any,
  propertyId: string,
  patch: Record<string, any>
) {
  const { asPlainObject, mergePropDescription, reviewsForSync } = await import(
    "../src/lib/enrichedPropertyContent.js"
  );
  const nextPatch = { ...patch };
  if (nextPatch.propdescription !== undefined || nextPatch.reviews !== undefined) {
    const { rows: currentRows } = await pool.query(
      `SELECT data FROM base44.property WHERE id = $1`,
      [propertyId]
    );
    const current = currentRows[0]?.data && typeof currentRows[0].data === "object" ? currentRows[0].data : {};
    const descriptionPatch = asPlainObject(nextPatch.propdescription);
    if (descriptionPatch) {
      nextPatch.propdescription = mergePropDescription(
        asPlainObject(current.propdescription) || asPlainObject(current.internal_notes) || {},
        descriptionPatch
      );
    } else {
      delete nextPatch.propdescription;
    }
    if (!reviewsForSync(nextPatch)) delete nextPatch.reviews;
  }
  const { rows } = await pool.query(
    `UPDATE base44.property
     SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb, updated_date = now()
     WHERE id = $1
     RETURNING id, data`,
    [propertyId, JSON.stringify({ ...nextPatch, updated_date: new Date().toISOString() })]
  );
  if (!rows[0]) return null;
  const record = {
    ...(rows[0].data && typeof rows[0].data === "object" ? rows[0].data : {}),
    id: rows[0].id,
  };
  try {
    const { syncPropertyRecordToCms } = await import("./sync-property-to-cms.js");
    await syncPropertyRecordToCms(record, { base44Id: record.id });
  } catch (e: any) {
    console.warn("[property-mapping] cms sync failed:", e?.message || e);
  }
  return record;
}
