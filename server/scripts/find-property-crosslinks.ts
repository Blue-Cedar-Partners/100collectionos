/**
 * Detect cross-linked property identities (wrong supabase_property_id / CMS URL).
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { getNeonPool } from "../neon-db.js";

function norm(s: unknown) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
function compact(s: unknown) {
  return norm(s).replace(/\s+/g, "");
}
function namesCompatible(a: unknown, b: unknown) {
  const aa = compact(a);
  const bb = compact(b);
  if (!aa || !bb) return false;
  return aa === bb || aa.includes(bb) || bb.includes(aa);
}
function partnersCompatible(a: unknown, b: unknown) {
  const aa = norm(a);
  const bb = norm(b);
  if (!aa || !bb) return true;
  return aa === bb || aa.includes(bb) || bb.includes(aa);
}
function urlsCompatible(a: unknown, b: unknown) {
  const aa = String(a || "")
    .trim()
    .replace(/\/+$/, "")
    .toLowerCase();
  const bb = String(b || "")
    .trim()
    .replace(/\/+$/, "")
    .toLowerCase();
  if (!aa || !bb) return true;
  return aa === bb || aa.includes(bb) || bb.includes(aa);
}
function destFromUrl(url: unknown) {
  const raw = String(url || "");
  const m = raw.match(/\/destinations\/([^/]+)\//i);
  return m?.[1]?.toLowerCase() || "";
}

async function main() {
  const pool = getNeonPool();

  const { rows: dups } = await pool.query(
    `SELECT data->>'supabase_property_id' AS sb,
            COUNT(*)::int AS n,
            jsonb_agg(jsonb_build_object(
              'id', id,
              'name', data->>'property_name',
              'partner', data->>'partner_name',
              'market', data->>'market',
              'vrm', data->>'vrm_url',
              'listing', data->>'listing_url',
              'status', data->>'status'
            ) ORDER BY id) AS props
     FROM base44.property
     WHERE NULLIF(BTRIM(COALESCE(data->>'supabase_property_id','')),'') IS NOT NULL
       AND data->>'supabase_property_id' NOT IN ('null','undefined')
     GROUP BY 1
     HAVING COUNT(*) > 1
     ORDER BY COUNT(*) DESC, 1`
  );

  const { rows: linked } = await pool.query(
    `SELECT p.id,
            p.data->>'property_name' AS b_name,
            p.data->>'partner_name' AS b_partner,
            p.data->>'market' AS b_market,
            p.data->>'status' AS b_status,
            p.data->>'vrm_url' AS b_vrm,
            p.data->>'listing_url' AS b_listing,
            p.data->>'supabase_property_id' AS sb,
            s.name AS s_name,
            s.partner_name AS s_partner,
            s.destination AS s_dest,
            s.url AS s_url,
            s.vrm_url AS s_vrm,
            s.status AS s_status
     FROM base44.property p
     JOIN supabase.propertiesbase44 s
       ON s.id::text = NULLIF(BTRIM(p.data->>'supabase_property_id'), '')
     WHERE NULLIF(BTRIM(COALESCE(p.data->>'supabase_property_id','')),'') IS NOT NULL`
  );

  const mismatches = [];
  for (const r of linked) {
    const nameOk = namesCompatible(r.b_name, r.s_name);
    const partnerOk = partnersCompatible(r.b_partner, r.s_partner);
    const vrmOk = urlsCompatible(r.b_vrm, r.s_vrm);
    if (!nameOk || (!partnerOk && !vrmOk)) {
      mismatches.push({
        id: r.id,
        sb: r.sb,
        base44: {
          name: r.b_name,
          partner: r.b_partner,
          market: r.b_market,
          status: r.b_status,
          vrm: r.b_vrm,
          listing: r.b_listing,
        },
        supabase: {
          name: r.s_name,
          partner: r.s_partner,
          dest: r.s_dest,
          url: r.s_url,
          vrm: r.s_vrm,
          status: r.s_status,
        },
        flags: { nameOk, partnerOk, vrmOk },
      });
    }
  }

  const { rows: cmsRows } = await pool.query(
    `SELECT id, name, destination, url, vrm_url, listing_url, partner_name,
            supabase_property_id, base44_property_id, status
     FROM cms.properties
     WHERE COALESCE(url,'') LIKE '/destinations/%/%'
        OR NULLIF(BTRIM(COALESCE(supabase_property_id,'')),'') IS NOT NULL`
  );

  const cmsBad = [];
  for (const row of cmsRows) {
    const urlDest = destFromUrl(row.url);
    const dest = String(row.destination || "")
      .toLowerCase()
      .replace(/\s+/g, "-");
    const destMismatch =
      !!urlDest &&
      !!dest &&
      dest !== urlDest &&
      !dest.includes(urlDest) &&
      !urlDest.includes(dest.replace(/-/g, ""));

    let sbMismatch = null as null | Record<string, unknown>;
    if (row.supabase_property_id) {
      const { rows: sb } = await pool.query(
        `SELECT id, name, partner_name, destination, url, vrm_url
         FROM supabase.propertiesbase44
         WHERE id::text = $1`,
        [String(row.supabase_property_id)]
      );
      if (sb[0] && !namesCompatible(row.name, sb[0].name)) {
        sbMismatch = {
          sb: sb[0].id,
          sbName: sb[0].name,
          sbPartner: sb[0].partner_name,
          sbDest: sb[0].destination,
          sbUrl: sb[0].url,
        };
      }
    }

    if (destMismatch || sbMismatch) {
      cmsBad.push({
        id: row.id,
        name: row.name,
        partner: row.partner_name,
        destination: row.destination,
        url: row.url,
        supabase_property_id: row.supabase_property_id,
        base44_property_id: row.base44_property_id,
        destMismatch: destMismatch || false,
        urlDest,
        sbMismatch,
      });
    }
  }

  // Suggested repairs for base44 mismatches: find correct supabase by vrm/name
  const repairs = [];
  for (const m of mismatches) {
    const candidates = [];
    if (m.base44.vrm) {
      const { rows } = await pool.query(
        `SELECT id, name, partner_name, destination, url, vrm_url
         FROM supabase.propertiesbase44
         WHERE lower(regexp_replace(COALESCE(vrm_url,''), '/+$', '')) =
               lower(regexp_replace($1, '/+$', ''))
            OR lower(COALESCE(url,'')) = lower($1)
         LIMIT 5`,
        [String(m.base44.vrm)]
      );
      candidates.push(...rows.map((r) => ({ ...r, via: "vrm" })));
    }
    const { rows: byName } = await pool.query(
      `SELECT id, name, partner_name, destination, url, vrm_url
       FROM supabase.propertiesbase44
       WHERE lower(regexp_replace(COALESCE(name,''), '[^a-z0-9]+', '', 'g')) =
             lower(regexp_replace($1, '[^a-z0-9]+', '', 'g'))
       LIMIT 8`,
      [String(m.base44.name || "")]
    );
    for (const r of byName) {
      if (!candidates.some((c) => String(c.id) === String(r.id))) {
        candidates.push({ ...r, via: "name" });
      }
    }
    const best =
      candidates.find(
        (c) =>
          namesCompatible(c.name, m.base44.name) &&
          (partnersCompatible(c.partner_name, m.base44.partner) ||
            urlsCompatible(c.vrm_url, m.base44.vrm))
      ) || null;
    repairs.push({
      ...m,
      suggestedSb: best ? String(best.id) : null,
      suggested: best,
      candidates: candidates.slice(0, 5),
    });
  }

  const out = {
    duplicateSbClaims: dups.length,
    duplicates: dups,
    base44SupabaseMismatches: mismatches.length,
    mismatches: repairs,
    cmsIssues: cmsBad.length,
    cmsBad,
  };

  const here = dirname(fileURLToPath(import.meta.url));
  const path = resolve(here, "../../.tmp/property-crosslinks.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(out, null, 2));
  console.log(
    JSON.stringify(
      {
        duplicateSbClaims: out.duplicateSbClaims,
        base44SupabaseMismatches: out.base44SupabaseMismatches,
        cmsIssues: out.cmsIssues,
        path,
        sampleMismatches: repairs.slice(0, 15).map((r) => ({
          id: r.id,
          name: r.base44.name,
          wrongSb: r.sb,
          wrongName: r.supabase.name,
          suggestedSb: r.suggestedSb,
          suggestedName: r.suggested?.name,
        })),
        sampleCms: cmsBad.slice(0, 15),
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
