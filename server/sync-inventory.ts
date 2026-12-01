/**
 * Neon-local syncInventory.
 * Imports missing partners/properties from Sanity showcase into Neon
 * base44.* + cms.properties (SoT).
 */
import { getNeonPool, json, newId } from "./neon-db.js";
import { requireAdmin } from "./require-session.js";

const SANITY_PROJECT_ID = "b2yibrs1";
const SANITY_DATASET = "production";
const SANITY_API_VERSION = "2021-06-07";

const DEST_META: Record<string, { state: string; region: string }> = {
  "orange-beach-and-gulf-shores": { state: "Alabama", region: "Southeast" },
  scottsdale: { state: "Arizona", region: "Southwest" },
  "san-diego": { state: "California", region: "West" },
  "newport-beach": { state: "California", region: "West" },
  "aspen-snowmass": { state: "Colorado", region: "Mountain West" },
  "vail-valley": { state: "Colorado", region: "Mountain West" },
  "winter-park": { state: "Colorado", region: "Mountain West" },
  telluride: { state: "Colorado", region: "Mountain West" },
  "washington-dc": { state: "District of Columbia", region: "Northeast" },
  "perdido-key": { state: "Florida", region: "Southeast" },
  orlando: { state: "Florida", region: "Southeast" },
  "south-walton-florida": { state: "Florida", region: "Southeast" },
  "anna-maria-island-and-sarasota": { state: "Florida", region: "Southeast" },
  destin: { state: "Florida", region: "Southeast" },
  "amelia-island": { state: "Florida", region: "Southeast" },
  "30a": { state: "Florida", region: "Southeast" },
};

function slugToName(slug: string | null | undefined) {
  if (!slug) return null;
  return slug
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ")
    .replace(/\s+And\s+/g, " & ")
    .trim();
}

async function sanityQuery(query: string) {
  const encoded = encodeURIComponent(query);
  const url = `https://${SANITY_PROJECT_ID}.api.sanity.io/v${SANITY_API_VERSION}/data/query/${SANITY_DATASET}?query=${encoded}`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Sanity API error: ${resp.status}`);
  const data = await resp.json();
  return data.result;
}

export async function handleSyncInventory(req: any, res: any, _body: any = {}) {
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });

  const gate = await requireAdmin(req);
  if ("error" in gate && gate.error) return json(res, gate.error, { error: gate.message });

  const pool = getNeonPool();
  const vrms = await sanityQuery(
    `*[_type=="vrm"]{_id,slug,title,destinations[]->{_id,slug,title},"properties":showcase[]{name,roomcount,bathrooms,occupancy,slug,propertyLink}}`
  );

  const { rows: existingPartners } = await pool.query(`SELECT id, data FROM base44.partner`);
  const { rows: existingProperties } = await pool.query(`SELECT id, data FROM base44.property`);

  const existingPartnerNames = new Set(
    existingPartners.map((p) =>
      String((p.data && typeof p.data === "object" ? p.data : {}).partner_name || "")
        .toLowerCase()
        .trim()
    )
  );
  const partnerNameToId: Record<string, string> = {};
  for (const p of existingPartners) {
    const data = p.data && typeof p.data === "object" ? p.data : {};
    const key = String(data.partner_name || "")
      .toLowerCase()
      .trim();
    if (key) partnerNameToId[key] = p.id;
  }
  const existingPropertyKeys = new Set(
    existingProperties.map((p) => {
      const data = p.data && typeof p.data === "object" ? p.data : {};
      return `${String(data.partner_name || "")
        .toLowerCase()
        .trim()}||${String(data.property_name || "")
        .toLowerCase()
        .trim()}`;
    })
  );

  let newPartners = 0;
  let newProperties = 0;
  const { insertPropertyAndSyncCms } = await import("./property-mapping.js");

  for (const vrm of vrms || []) {
    if (!vrm.title && !vrm.slug?.current) continue;
    const partnerName = vrm.title || slugToName(vrm.slug?.current);
    if (!partnerName || partnerName === "Test Group") continue;

    const partnerKey = partnerName.toLowerCase().trim();
    let partnerId = partnerNameToId[partnerKey];

    if (!existingPartnerNames.has(partnerKey)) {
      let market: string | null = null;
      let region: string | null = null;
      if (vrm.destinations?.length) {
        const dest = vrm.destinations[0];
        market = dest.title || slugToName(dest.slug?.current);
        const destMeta = DEST_META[dest.slug?.current];
        if (destMeta) region = destMeta.region;
      }
      partnerId = newId();
      const partnerData = {
        id: partnerId,
        partner_name: partnerName,
        company_name: partnerName,
        market,
        region,
        partner_type: "property_manager",
        status: "live",
        onboarding_stage: "live",
        contract_status: "signed",
        billing_status: "active",
      };
      await pool.query(
        `INSERT INTO base44.partner (id, created_date, updated_date, data)
         VALUES ($1, now(), now(), $2::jsonb)`,
        [partnerId, JSON.stringify(partnerData)]
      );
      partnerNameToId[partnerKey] = partnerId;
      existingPartnerNames.add(partnerKey);
      newPartners += 1;
    }

    if (!vrm.properties) continue;
    const market =
      vrm.destinations?.[0]?.title || slugToName(vrm.destinations?.[0]?.slug?.current) || null;
    const destSlug = vrm.destinations?.[0]?.slug?.current;

    for (const prop of vrm.properties) {
      const propSlug = prop.slug?.current;
      const propName = prop.name || slugToName(propSlug);
      if (!propName) continue;

      const propKey = `${partnerKey}||${propName.toLowerCase().trim()}`;
      if (existingPropertyKeys.has(propKey)) continue;

      await insertPropertyAndSyncCms(pool, {
        property_name: propName,
        partner_id: partnerId || null,
        partner_name: partnerName,
        market,
        bedrooms: prop.roomcount ? parseFloat(prop.roomcount) : null,
        bathrooms: prop.bathrooms ? parseFloat(prop.bathrooms) : null,
        sleeps: prop.occupancy ? parseFloat(prop.occupancy) : null,
        listing_url:
          prop.propertyLink ||
          (destSlug && propSlug
            ? `https://theonehundredcollection.com/destinations/${destSlug}/${propSlug}`
            : null),
        status: "active",
        onboarding_status: "complete",
        photography_status: "approved",
      });
      existingPropertyKeys.add(propKey);
      newProperties += 1;
    }
  }

  return json(res, 200, {
    success: true,
    newPartners,
    newProperties,
    message:
      newPartners === 0 && newProperties === 0
        ? "Everything is up to date — no new partners or properties found."
        : `Sync complete: added ${newPartners} new partner(s) and ${newProperties} new property(ies).`,
  });
}
