/**
 * Fix clear property identity cross-links (wrong supabase_property_id / contaminated VRM).
 */
import { getNeonPool } from "../neon-db.js";
import { syncPropertyRecordToCms } from "../sync-property-to-cms.js";

function normName(s: unknown) {
  return String(s || "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function compact(s: unknown) {
  return normName(s).replace(/\s+/g, "");
}
function namesCompatible(a: unknown, b: unknown) {
  const aa = compact(a);
  const bb = compact(b);
  if (!aa || !bb) return false;
  if (aa === bb || aa.includes(bb) || bb.includes(aa)) return true;
  const ta = new Set(normName(a).split(" ").filter(Boolean));
  const tb = new Set(normName(b).split(" ").filter(Boolean));
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  return inter >= Math.min(ta.size, tb.size) * 0.7;
}

function urlsSame(a: unknown, b: unknown) {
  const aa = String(a || "")
    .trim()
    .replace(/\/+$/, "")
    .toLowerCase();
  const bb = String(b || "")
    .trim()
    .replace(/\/+$/, "")
    .toLowerCase();
  return !!aa && aa === bb;
}

function partnersCompatible(a: unknown, b: unknown) {
  const aa = compact(a);
  const bb = compact(b);
  if (!aa || !bb) return true;
  return aa === bb || aa.includes(bb) || bb.includes(aa);
}

async function loadProperty(id: string) {
  const pool = getNeonPool();
  const { rows } = await pool.query(`SELECT id, data FROM base44.property WHERE id = $1`, [id]);
  return rows[0] || null;
}

async function setBase44Fields(id: string, patch: Record<string, unknown>) {
  const pool = getNeonPool();
  const row = await loadProperty(id);
  if (!row) throw new Error(`missing property ${id}`);
  const next = { ...(row.data || {}), ...patch, updated_date: new Date().toISOString() };
  await pool.query(
    `UPDATE base44.property
     SET data = $2::jsonb, updated_date = NOW()
     WHERE id = $1`,
    [id, JSON.stringify(next)]
  );
  return next;
}

async function syncCms(id: string, data: Record<string, any>, supabaseId?: string | null) {
  return syncPropertyRecordToCms(
    { ...data, id },
    {
      base44Id: id,
      supabaseId: supabaseId || data.supabase_property_id || null,
      cmsId: `base44:${id}`,
    }
  );
}

async function main() {
  const pool = getNeonPool();
  const actions: Array<Record<string, unknown>> = [];

  // ---- Explicit known bad cross-links ----

  // 1) Villa in Palmilla wrongly linked to Lark 4 (Cascara / Sunriver).
  {
    const id = "69d3de83f5868341791507b0";
    const listing = "https://www.escapetocabo.com/listings/256337";
    const { rows: matches } = await pool.query(
      `SELECT id, name, partner_name, destination, url, vrm_url
       FROM supabase.propertiesbase44
       WHERE vrm_url ILIKE '%256337%'
          OR url ILIKE '%villa-in-palmilla%'
          OR (partner_name ILIKE '%escape to cabo%' AND name ILIKE '%palmilla%' AND name ILIKE '%villa%')
       ORDER BY id`
    );
    const best =
      matches.find((r) => /256337/.test(String(r.vrm_url || ""))) ||
      matches.find((r) => namesCompatible(r.name, "Villa in Palmilla")) ||
      null;

    const patch: Record<string, unknown> = {
      vrm_url: listing,
      listing_url: listing,
    };
    if (best) {
      patch.supabase_property_id = String(best.id);
      actions.push({
        action: "relink",
        id,
        name: "Villa in Palmilla",
        fromSb: "507",
        toSb: String(best.id),
        toName: best.name,
      });
    } else {
      patch.supabase_property_id = null;
      actions.push({
        action: "unlink",
        id,
        name: "Villa in Palmilla",
        fromSb: "507",
        reason: "no matching Escape to Cabo supabase row for listing 256337",
      });
    }
    const data = await setBase44Fields(id, patch);
    await syncCms(id, data, best ? String(best.id) : null);
    await pool.query(
      `UPDATE cms.properties
       SET supabase_property_id = $2,
           vrm_url = $3,
           listing_url = $3,
           partner_name = 'Escape to Cabo',
           destination = COALESCE(destination, 'Los Cabos'),
           url = COALESCE(NULLIF(url,''), '/destinations/los-cabos/villa-in-palmilla')
       WHERE id = $1 OR base44_property_id = $4`,
      [
        `base44:${id}`,
        best ? String(best.id) : null,
        listing,
        id,
      ]
    );
  }

  // 2) Fort Sherman (inactive) wrongly shares Coligny Beach supabase id 100.
  {
    const id = "69d3def71bc64341d297acc5";
    const data = await setBase44Fields(id, { supabase_property_id: null });
    await syncCms(id, data, null);
    await pool.query(
      `UPDATE cms.properties
       SET supabase_property_id = NULL
       WHERE id = $1 OR base44_property_id = $2`,
      [`base44:${id}`, id]
    );
    actions.push({
      action: "unlink",
      id,
      name: "Fort Sherman",
      fromSb: "100",
      reason: "shared Coligny Beach supabase id; no Fort Sherman supabase row",
    });
  }

  // 3) Copperline Lodge/Ridge naming inconsistency — same VRM/url. Prefer Lodge (VRM unit name).
  {
    await pool.query(
      `UPDATE supabase.propertiesbase44
       SET name = 'Copperline Lodge'
       WHERE id::text = '1068' AND name ILIKE 'Copperline Ridge'`
    );
    await pool.query(
      `UPDATE cms.properties
       SET name = 'Copperline Lodge',
           url = '/destinations/blue-ridge/copperline-lodge',
           slug = 'copperline-lodge'
       WHERE supabase_property_id = '1068'
          OR id IN ('supabase:1068', 'base44:69d3dc25d19f98213f0906a5', 'base44:69d3dcc353e2e04a3a144907')`
    );
    for (const id of ["69d3dc25d19f98213f0906a5", "69d3dcc353e2e04a3a144907"]) {
      const data = await setBase44Fields(id, {
        property_name: "Copperline Lodge",
        supabase_property_id: "1068",
        vrm_url:
          "https://www.southerncomfortcabinrentals.com/vrp/unit/Copperline_Lodge-55-15",
        listing_url:
          "https://www.southerncomfortcabinrentals.com/vrp/unit/Copperline_Lodge-55-15",
      });
      await syncCms(id, data, "1068");
    }
    actions.push({
      action: "rename_align",
      sb: "1068",
      name: "Copperline Lodge",
      reason: "VRM/unit path is Copperline_Lodge; Ridge was a display mismatch",
    });
  }

  // 4) Griffins Getaway/Gateway — same VRM. Prefer Getaway (partner URL).
  {
    await pool.query(
      `UPDATE supabase.propertiesbase44
       SET name = $1
       WHERE id::text = '69'`,
      ["Griffins' Island Getaway"]
    );
    await pool.query(
      `UPDATE cms.properties
       SET name = $1,
           slug = 'griffins-island-getaway',
           url = '/destinations/anna-maria-island-and-sarasota/griffins-island-getaway'
       WHERE supabase_property_id = '69'
          OR id IN ('supabase:69', 'base44:69d3e0b5014285b21a062c55')`,
      ["Griffins' Island Getaway"]
    );
    const id = "69d3e0b5014285b21a062c55";
    const data = await setBase44Fields(id, {
      property_name: "Griffins' Island Getaway",
      supabase_property_id: "69",
    });
    await syncCms(id, data, "69");
    actions.push({
      action: "rename_align",
      sb: "69",
      name: "Griffins' Island Getaway",
      reason: "partner VRM path uses Getaway; Gateway was a typo/display mismatch",
    });
  }

  // ---- Sweep: active base44 rows whose linked supabase row is a different property ----
  const { rows: linked } = await pool.query(
    `SELECT p.id,
            p.data->>'property_name' AS b_name,
            p.data->>'partner_name' AS b_partner,
            p.data->>'vrm_url' AS b_vrm,
            p.data->>'listing_url' AS b_listing,
            p.data->>'supabase_property_id' AS sb,
            s.name AS s_name,
            s.partner_name AS s_partner,
            s.vrm_url AS s_vrm,
            s.url AS s_url,
            s.destination AS s_dest
     FROM base44.property p
     JOIN supabase.propertiesbase44 s
       ON s.id::text = NULLIF(BTRIM(p.data->>'supabase_property_id'), '')
     WHERE COALESCE(p.data->>'status','active') = 'active'`
  );

  for (const row of linked) {
    if (namesCompatible(row.b_name, row.s_name)) continue;
    // Same VRM host path means rename, not cross-link.
    const bVrm = String(row.b_vrm || "").replace(/\/+$/, "").toLowerCase();
    const sVrm = String(row.s_vrm || "").replace(/\/+$/, "").toLowerCase();
    if (bVrm && sVrm && bVrm === sVrm) continue;

    // Partner mismatch + name mismatch => unlink unless we can find a better sb.
    const { rows: byVrm } = row.b_vrm
      ? await pool.query(
          `SELECT id, name, partner_name, vrm_url, url
           FROM supabase.propertiesbase44
           WHERE lower(regexp_replace(COALESCE(vrm_url,''), '/+$', '')) =
                 lower(regexp_replace($1, '/+$', ''))
           LIMIT 5`,
          [String(row.b_vrm)]
        )
      : { rows: [] as any[] };
    const { rows: byListing } = row.b_listing && /^https?:/i.test(String(row.b_listing))
      ? await pool.query(
          `SELECT id, name, partner_name, vrm_url, url
           FROM supabase.propertiesbase44
           WHERE lower(regexp_replace(COALESCE(vrm_url,''), '/+$', '')) =
                 lower(regexp_replace($1, '/+$', ''))
              OR lower(COALESCE(url,'')) = lower($1)
           LIMIT 5`,
          [String(row.b_listing)]
        )
      : { rows: [] as any[] };

    const candidates = [...byVrm, ...byListing];
    const best =
      candidates.find(
        (c) =>
          namesCompatible(c.name, row.b_name) &&
          String(c.id) !== String(row.sb)
      ) || null;

    if (best) {
      const data = await setBase44Fields(String(row.id), {
        supabase_property_id: String(best.id),
      });
      await syncCms(String(row.id), data, String(best.id));
      actions.push({
        action: "relink_sweep",
        id: row.id,
        name: row.b_name,
        fromSb: row.sb,
        fromName: row.s_name,
        toSb: String(best.id),
        toName: best.name,
      });
    } else {
      // Only unlink when clearly different partners.
      if (partnersCompatible(row.b_partner, row.s_partner)) continue;
      const patch: Record<string, unknown> = { supabase_property_id: null };
      // Contaminated VRM copied from the wrong supabase row — prefer listing URL.
      if (
        bVrm &&
        sVrm &&
        bVrm === sVrm &&
        row.b_listing &&
        String(row.b_listing).startsWith("http") &&
        !urlsSame(row.b_listing, row.b_vrm)
      ) {
        patch.vrm_url = row.b_listing;
      }
      const data = await setBase44Fields(String(row.id), patch);
      await syncCms(String(row.id), data, null);
      await pool.query(
        `UPDATE cms.properties
         SET supabase_property_id = NULL
         WHERE id = $1 OR base44_property_id = $2`,
        [`base44:${row.id}`, row.id]
      );
      actions.push({
        action: "unlink_sweep",
        id: row.id,
        name: row.b_name,
        fromSb: row.sb,
        fromName: row.s_name,
        reason: "name+partner mismatch without a better supabase match",
      });
    }
  }

  // Verify remaining real mismatches
  const { rows: remaining } = await pool.query(
    `SELECT p.id,
            p.data->>'property_name' AS b_name,
            p.data->>'partner_name' AS b_partner,
            p.data->>'supabase_property_id' AS sb,
            s.name AS s_name,
            s.partner_name AS s_partner,
            s.destination AS s_dest
     FROM base44.property p
     JOIN supabase.propertiesbase44 s
       ON s.id::text = NULLIF(BTRIM(p.data->>'supabase_property_id'), '')
     WHERE COALESCE(p.data->>'status','active') = 'active'`
  );
  const leftover = remaining.filter((r) => !namesCompatible(r.b_name, r.s_name));

  console.log(
    JSON.stringify(
      {
        actions,
        leftoverNameMismatches: leftover.map((r) => ({
          id: r.id,
          name: r.b_name,
          partner: r.b_partner,
          sb: r.sb,
          sbName: r.s_name,
          sbPartner: r.s_partner,
          sbDest: r.s_dest,
        })),
      },
      null,
      2
    )
  );

  await pool.end();
}

main().catch(async (e) => {
  console.error(e);
  try {
    await getNeonPool().end();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
