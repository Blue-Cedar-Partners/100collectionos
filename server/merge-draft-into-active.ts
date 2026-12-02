/**
 * Fill empty fields on active property listings from richer draft (or linked)
 * sibling rows, then sync Neon cms.properties (SoT).
 *
 * Modes:
 *  - linked: base44 active ↔ propertiesbase44 (by supabase_property_id)
 *  - twins:  cms active ↔ cms draft with same name+partner
 */
import { getNeonPool, json } from "./neon-db.js";

function asString(v: unknown) {
  if (v == null) return "";
  return String(v).trim();
}

function isEmpty(v: unknown) {
  if (v == null) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") {
    const s = JSON.stringify(v);
    return s === "{}" || s === "[]" || s === "null";
  }
  return false;
}

function parseMaybeJson(v: unknown) {
  if (v == null) return null;
  if (typeof v === "object") return v;
  if (typeof v !== "string") return v;
  const t = v.trim();
  if (!t) return null;
  try {
    return JSON.parse(t);
  } catch {
    return v;
  }
}

function pickFilled(activeVal: unknown, draftVal: unknown) {
  if (!isEmpty(activeVal)) return { changed: false, value: activeVal };
  if (isEmpty(draftVal)) return { changed: false, value: activeVal };
  return { changed: true, value: draftVal };
}

const B44_FROM_SB: Array<{ b44: string; sb: string; json?: boolean }> = [
  { b44: "address", sb: "address" },
  { b44: "short_summary", sb: "excerpt" },
  { b44: "excerpt", sb: "excerpt" },
  { b44: "description", sb: "text" },
  { b44: "text", sb: "text" },
  { b44: "headline", sb: "headline" },
  { b44: "unique_features", sb: "unique_feature" },
  { b44: "unique_feature", sb: "unique_feature" },
  { b44: "why_100_collection", sb: "why_onehundred" },
  { b44: "why_onehundred", sb: "why_onehundred" },
  { b44: "best_fit_guest", sb: "best_fit_guest" },
  { b44: "design_style_notes", sb: "design_style_notes" },
  { b44: "market", sb: "destination" },
  { b44: "listing_url", sb: "vrm_url" },
  { b44: "vrm_url", sb: "vrm_url" },
  { b44: "bedrooms", sb: "bedrooms" },
  { b44: "bathrooms", sb: "bathrooms" },
  { b44: "sleeps", sb: "occupancy" },
  { b44: "latitude", sb: "latitude" },
  { b44: "longitude", sb: "longitude" },
  { b44: "photo_urls", sb: "images", json: true },
  { b44: "seo_title", sb: "seo_title" },
  { b44: "seo_description", sb: "seo_description" },
];

const SB_FROM_B44: Array<{ sb: string; b44: string; json?: boolean }> = [
  { sb: "address", b44: "address" },
  { sb: "excerpt", b44: "short_summary" },
  { sb: "text", b44: "description" },
  { sb: "headline", b44: "headline" },
  { sb: "unique_feature", b44: "unique_features" },
  { sb: "why_onehundred", b44: "why_100_collection" },
  { sb: "best_fit_guest", b44: "best_fit_guest" },
  { sb: "design_style_notes", b44: "design_style_notes" },
  { sb: "destination", b44: "market" },
  { sb: "vrm_url", b44: "listing_url" },
  { sb: "bedrooms", b44: "bedrooms" },
  { sb: "bathrooms", b44: "bathrooms" },
  { sb: "occupancy", b44: "sleeps" },
  { sb: "latitude", b44: "latitude" },
  { sb: "longitude", b44: "longitude" },
  { sb: "images", b44: "photo_urls", json: true },
  { sb: "seo_title", b44: "seo_title" },
  { sb: "seo_description", b44: "seo_description" },
];

const CMS_FILL_FIELDS = [
  "address",
  "location_full",
  "location_city",
  "location_state",
  "location_country",
  "excerpt",
  "short_summary",
  "text",
  "description",
  "headline",
  "unique_feature",
  "unique_features",
  "why_onehundred",
  "why_100_collection",
  "best_fit_guest",
  "design_style_notes",
  "property_image",
  "images",
  "photo_urls",
  "vrm_images",
  "bedrooms",
  "bathrooms",
  "half_bathrooms",
  "occupancy",
  "sleeps",
  "latitude",
  "longitude",
  "destination",
  "market",
  "vrm_url",
  "listing_url",
  "url",
  "filtered_amenities",
  "amenities",
  "seo_title",
  "seo_description",
  "pet_friendly",
  "pet_policy_url",
] as const;

type MergeResult = {
  dry_run: boolean;
  linked: {
    examined: number;
    b44_patched: number;
    sb_patched: number;
    sb_promoted_active: number;
    cms_synced: number;
    fields_filled: Record<string, number>;
    samples: any[];
  };
  twins: {
    examined: number;
    active_patched: number;
    fields_filled: Record<string, number>;
    samples: any[];
  };
};

export async function mergeDraftIntoActive(opts: { dryRun?: boolean; limit?: number } = {}) {
  const dryRun = opts.dryRun !== false;
  const limit = Math.min(Math.max(Number(opts.limit || 5000), 1), 10000);
  const pool = getNeonPool();
  const result: MergeResult = {
    dry_run: dryRun,
    linked: {
      examined: 0,
      b44_patched: 0,
      sb_patched: 0,
      sb_promoted_active: 0,
      cms_synced: 0,
      fields_filled: {},
      samples: [],
    },
    twins: {
      examined: 0,
      active_patched: 0,
      fields_filled: {},
      samples: [],
    },
  };

  const bump = (bag: Record<string, number>, key: string) => {
    bag[key] = (bag[key] || 0) + 1;
  };

  // --- Pass 1: linked base44 active ↔ propertiesbase44 ---
  const { rows: linked } = await pool.query(
    `SELECT
       b.id AS b44_id,
       b.data AS b44_data,
       s.id AS sb_id,
       s.*
     FROM base44.property b
     JOIN supabase.propertiesbase44 s
       ON s.id::text = b.data->>'supabase_property_id'
       OR s.row_id::text = b.data->>'supabase_property_id'
     WHERE lower(coalesce(b.data->>'status','')) = 'active'
       AND (b.data->>'archived_at' IS NULL OR b.data->>'archived_at' = '')
     ORDER BY b.updated_date DESC NULLS LAST
     LIMIT $1`,
    [limit]
  );

  const { syncPropertyRecordToCms } = await import("./sync-property-to-cms.js");

  for (const row of linked) {
    result.linked.examined += 1;
    const b44 = {
      ...(row.b44_data && typeof row.b44_data === "object" ? row.b44_data : {}),
      id: row.b44_id,
    };
    const sb: Record<string, any> = { ...row };
    delete sb.b44_id;
    delete sb.b44_data;
    delete sb.sb_id;

    const b44Patch: Record<string, unknown> = {};
    const sbPatch: Record<string, unknown> = {};
    const filledNow: string[] = [];

    for (const map of B44_FROM_SB) {
      const draftVal = map.json ? parseMaybeJson(sb[map.sb]) : sb[map.sb];
      const { changed, value } = pickFilled(b44[map.b44], draftVal);
      if (!changed) continue;
      b44Patch[map.b44] = value;
      filledNow.push(`b44.${map.b44}`);
      bump(result.linked.fields_filled, `b44.${map.b44}`);
    }

    for (const map of SB_FROM_B44) {
      const srcVal = map.json ? parseMaybeJson(b44[map.b44]) : b44[map.b44];
      // Prefer listing_url → vrm_url when mapping URLs onto sb.
      const candidate =
        map.sb === "vrm_url"
          ? asString(b44.vrm_url) || asString(b44.listing_url) || srcVal
          : srcVal;
      const { changed, value } = pickFilled(sb[map.sb], candidate);
      if (!changed) continue;
      sbPatch[map.sb] =
        map.json && value != null && typeof value !== "string"
          ? JSON.stringify(value)
          : value;
      filledNow.push(`sb.${map.sb}`);
      bump(result.linked.fields_filled, `sb.${map.sb}`);
    }

    const promote =
      String(sb.status || "").toLowerCase() !== "active" ||
      !(sb.active === true || sb.active === "true");
    if (promote) {
      sbPatch.status = "active";
      sbPatch.active = true;
      sbPatch.portal_visible = true;
      filledNow.push("sb.status→active");
      bump(result.linked.fields_filled, "sb.status→active");
    }

    if (!filledNow.length) continue;

    if (result.linked.samples.length < 25) {
      result.linked.samples.push({
        name: b44.property_name || sb.name,
        partner: b44.partner_name || sb.partner_name,
        b44_id: row.b44_id,
        sb_id: row.sb_id || sb.id,
        filled: filledNow,
      });
    }

    if (dryRun) {
      if (Object.keys(b44Patch).length) result.linked.b44_patched += 1;
      if (Object.keys(sbPatch).length) result.linked.sb_patched += 1;
      if (promote) result.linked.sb_promoted_active += 1;
      continue;
    }

    if (Object.keys(b44Patch).length) {
      await pool.query(
        `UPDATE base44.property
         SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb,
             updated_date = now()
         WHERE id = $1`,
        [row.b44_id, JSON.stringify({ ...b44Patch, updated_date: new Date().toISOString() })]
      );
      result.linked.b44_patched += 1;
    }

    if (Object.keys(sbPatch).length) {
      const cols = Object.keys(sbPatch);
      const sets = cols.map((col, i) => {
        if (col === "images" || col === "filtered_amenities" || col === "categories" || col === "prop_categories") {
          return `${col} = $${i + 2}::jsonb`;
        }
        return `${col} = $${i + 2}`;
      });
      await pool.query(
        `UPDATE supabase.propertiesbase44 SET ${sets.join(", ")} WHERE id = $1`,
        [sb.id, ...cols.map((col) => sbPatch[col])]
      );
      result.linked.sb_patched += 1;
      if (promote) result.linked.sb_promoted_active += 1;
    }

    const merged = {
      ...sb,
      ...Object.fromEntries(
        Object.entries(sbPatch).map(([k, v]) => [
          k,
          k === "images" || k === "filtered_amenities" ? parseMaybeJson(v) : v,
        ])
      ),
      ...b44,
      ...b44Patch,
      property_name: b44.property_name || sb.name,
      status: "active",
      active: true,
      portal_visible: true,
      supabase_property_id: String(sb.id),
    };
    try {
      await syncPropertyRecordToCms(merged, {
        base44Id: row.b44_id,
        supabaseId: String(sb.id),
      });
      result.linked.cms_synced += 1;
    } catch (e: any) {
      console.warn("[mergeDraftIntoActive] cms sync failed:", row.b44_id, e?.message || e);
    }
  }

  // --- Pass 2: cms active ← cms draft twins (name + partner) ---
  const { rows: twinPairs } = await pool.query(
    `WITH norm AS (
       SELECT *,
         lower(trim(coalesce(nullif(property_name,''), nullif(name,'')))) AS nkey,
         lower(trim(coalesce(partner_name,''))) AS pkey
       FROM cms.properties
     )
     SELECT a.id AS active_id, d.id AS draft_id
     FROM norm a
     JOIN norm d
       ON a.nkey = d.nkey AND a.pkey = d.pkey AND a.id <> d.id
     WHERE lower(coalesce(a.status,'')) = 'active'
       AND lower(coalesce(d.status,'')) = 'draft'
       AND a.nkey <> ''
     ORDER BY a.updated_at DESC NULLS LAST
     LIMIT $1`,
    [limit]
  );

  for (const pair of twinPairs) {
    result.twins.examined += 1;
    const { rows: rows } = await pool.query(
      `SELECT * FROM cms.properties WHERE id = ANY($1::text[])`,
      [[pair.active_id, pair.draft_id]]
    );
    const active = rows.find((r) => r.id === pair.active_id);
    const draft = rows.find((r) => r.id === pair.draft_id);
    if (!active || !draft) continue;

    const patch: Record<string, unknown> = {};
    const filledNow: string[] = [];
    for (const field of CMS_FILL_FIELDS) {
      const { changed, value } = pickFilled(active[field], draft[field]);
      if (!changed) continue;
      patch[field] = value;
      filledNow.push(field);
      bump(result.twins.fields_filled, field);
    }
    if (!filledNow.length) continue;

    if (result.twins.samples.length < 25) {
      result.twins.samples.push({
        name: active.property_name || active.name,
        partner: active.partner_name,
        active_id: active.id,
        draft_id: draft.id,
        filled: filledNow,
      });
    }

    if (dryRun) {
      result.twins.active_patched += 1;
      continue;
    }

    const cols = Object.keys(patch);
    const jsonbCols = new Set([
      "images",
      "photo_urls",
      "vrm_images",
      "amenities",
      "filtered_amenities",
      "categories",
      "prop_categories",
      "tags",
      "reviews",
      "photo_alt_texts",
    ]);
    const sets = cols.map((col, i) =>
      jsonbCols.has(col) ? `"${col}" = $${i + 2}::jsonb` : `"${col}" = $${i + 2}`
    );
    const values = cols.map((col) => {
      const v = patch[col];
      if (jsonbCols.has(col) && v != null && typeof v !== "string") return JSON.stringify(v);
      return v;
    });
    await pool.query(
      `UPDATE cms.properties
       SET ${sets.join(", ")}, updated_at = NOW(), synced_at = NOW()
       WHERE id = $1`,
      [active.id, ...values]
    );
    result.twins.active_patched += 1;
  }

  return result;
}

export async function handleMergeDraftIntoActive(req: any, res: any, body: any = {}) {
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });
  const { requireAdmin } = await import("./require-session.js");
  const gate = await requireAdmin(req);
  if ("error" in gate && gate.error) return json(res, gate.error, { error: gate.message });

  try {
    const dryRun = body?.dryRun !== false && body?.apply !== true;
    const result = await mergeDraftIntoActive({
      dryRun,
      limit: body?.limit,
    });
    return json(res, 200, { ok: true, ...result });
  } catch (e: any) {
    console.error("[mergeDraftIntoActive]", e);
    return json(res, 500, { error: e?.message || "Merge failed" });
  }
}
