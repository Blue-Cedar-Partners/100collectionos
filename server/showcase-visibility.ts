import { getNeonPool } from "./neon-db.js";

function parseShowcase(raw: unknown): any[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function propertyMatchesShowcaseItem(item: any, propertyName: string, listingUrl?: string) {
  const name = String(propertyName || "").trim().toLowerCase();
  const itemName = String(item?.name || "").trim().toLowerCase();
  if (name && itemName === name) return true;
  const link = String(item?.propertyLink || "").replace(/\/+$/, "").toLowerCase();
  const url = String(listingUrl || "").replace(/\/+$/, "").toLowerCase();
  // A shared booking URL is not enough to identify a showcase row.
  if (url && link && (link === url || link.includes(url) || url.includes(link))) {
    if (!name || !itemName || itemName === name) return true;
  }
  const slug = String(item?.slug?.current || item?.slug || "").toLowerCase();
  const wantSlug = name.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (wantSlug && slug === wantSlug) return true;
  return false;
}

function sanityConfig() {
  const token =
    process.env.SANITY_WRITE_TOKEN ||
    process.env.SANITY_API_TOKEN ||
    process.env.SANITY_TOKEN ||
    "";
  const project = process.env.SANITY_PROJECT_ID || "b2yibrs1";
  const dataset = process.env.SANITY_DATASET || "production";
  return { token, project, dataset };
}

async function sanityMutate(mutations: any[]) {
  const { token, project, dataset } = sanityConfig();
  if (!token) return { skipped: true as const, reason: "no_token" };
  const res = await fetch(
    `https://${project}.api.sanity.io/v2021-10-21/data/mutate/${dataset}?returnIds=true`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ mutations }),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.warn("[showcase-visibility] Sanity mutate failed", res.status, data?.message || data);
    return { skipped: true as const, reason: "sanity_mutate_failed", error: data?.message || String(res.status) };
  }
  return { skipped: false as const, data };
}

async function unsetSanityShowcaseItem(sanityId: string, keys: string[]) {
  if (!sanityId || !keys.length) {
    return { skipped: true as const, reason: "nothing_to_unset" };
  }
  const mutations = keys.map((key) => ({
    patch: {
      id: sanityId,
      unset: [`showcase[_key=="${key}"]`],
    },
  }));
  const result = await sanityMutate(mutations);
  if (result.skipped) return result;
  return { skipped: false as const, unset: keys.length };
}

/** Rename/update a Sanity showcase row in place (keeps existing gallery images). */
export async function patchSanityShowcaseItem(
  sanityId: string,
  key: string,
  fields: Record<string, unknown>
) {
  if (!sanityId || !key) return { skipped: true as const, reason: "missing_ids" };
  const set: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(fields)) {
    set[`showcase[_key=="${key}"].${field}`] = value;
  }
  const result = await sanityMutate([{ patch: { id: sanityId, set } }]);
  if (result.skipped) return result;
  return { skipped: false as const, key, fields: Object.keys(fields) };
}

/**
 * When a property leaves active, remove it from the partner VRM showcase
 * (Neon cms.vrms + supabase.vrms). Also tries Sanity when a write token is configured.
 */
export async function removePropertyFromPartnerShowcase(opts: {
  partnerName?: string | null;
  propertyName?: string | null;
  listingUrl?: string | null;
}) {
  const partnerName = String(opts.partnerName || "").trim();
  const propertyName = String(opts.propertyName || "").trim();
  const listingUrl = String(opts.listingUrl || "").trim();
  if (!partnerName || (!propertyName && !listingUrl)) {
    return { ok: false, reason: "missing_identity" };
  }

  const pool = getNeonPool();

  // Prefer cms.vrms (portal/public SoT), fall back to supabase.vrms mirror.
  const { rows: cmsRows } = await pool.query(
    `SELECT id, sanity_id, showcase_json, partner_name
     FROM cms.vrms
     WHERE partner_name = $1 OR name = $1 OR title = $1
     ORDER BY updated_at DESC NULLS LAST
     LIMIT 3`,
    [partnerName]
  );
  const { rows: sbRows } = await pool.query(
    `SELECT id, sanity_id, showcase_json
     FROM supabase.vrms
     WHERE partner_name = $1 OR name = $1 OR title = $1
     ORDER BY updated_at DESC NULLS LAST
     LIMIT 1`,
    [partnerName]
  );

  let removedTotal = 0;
  let remaining = 0;
  let sanity: any = { skipped: true as const, reason: "no_sanity_id" };

  for (const vrm of cmsRows) {
    const showcase = parseShowcase(vrm.showcase_json);
    const keep: any[] = [];
    const removedKeys: string[] = [];
    for (const item of showcase) {
      if (propertyMatchesShowcaseItem(item, propertyName, listingUrl)) {
        if (item?._key) removedKeys.push(String(item._key));
        continue;
      }
      keep.push(item);
    }
    if (!removedKeys.length && keep.length === showcase.length) continue;
    await pool.query(
      `UPDATE cms.vrms SET showcase_json = $1::jsonb, updated_at = NOW(), synced_at = NOW() WHERE id = $2`,
      [JSON.stringify(keep), vrm.id]
    );
    removedTotal += removedKeys.length;
    remaining = keep.length;
    if (vrm.sanity_id) {
      sanity = await unsetSanityShowcaseItem(String(vrm.sanity_id), removedKeys);
    }
  }

  const sbVrm = sbRows[0];
  if (sbVrm) {
    const showcase = parseShowcase(sbVrm.showcase_json);
    const keep: any[] = [];
    const removedKeys: string[] = [];
    for (const item of showcase) {
      if (propertyMatchesShowcaseItem(item, propertyName, listingUrl)) {
        if (item?._key) removedKeys.push(String(item._key));
        continue;
      }
      keep.push(item);
    }
    if (removedKeys.length || keep.length !== showcase.length) {
      await pool.query(
        `UPDATE supabase.vrms SET showcase_json = $1::jsonb, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(keep), sbVrm.id]
      );
      removedTotal += removedKeys.length;
      remaining = keep.length;
      if (!cmsRows.length && sbVrm.sanity_id) {
        sanity = await unsetSanityShowcaseItem(String(sbVrm.sanity_id), removedKeys);
      }
    }
  }

  if (!cmsRows.length && !sbVrm) return { ok: false, reason: "vrm_not_found" };
  if (removedTotal === 0) return { ok: true, removed: 0, reason: "not_in_showcase" };

  return {
    ok: true,
    removed: removedTotal,
    remaining,
    sanity,
  };
}
