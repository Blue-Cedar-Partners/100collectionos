/**
 * Collapse cms.properties twin rows onto a single canonical id.
 *
 * Keep: preferred base44:{id} (active + destinations URL + richer gallery/copy).
 * Delete: supabase:* siblings and extra base44 drafts sharing the same
 *         supabase_property_id (or same partner+compact name when sb is missing).
 *
 * Usage:
 *   npx tsx server/scripts/consolidate-cms-property-twins.ts           # dry-run
 *   npx tsx server/scripts/consolidate-cms-property-twins.ts --apply
 */
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
for (const envFile of [".env.local", ".env"]) {
  const path = resolve(ROOT, envFile);
  if (!existsSync(path)) continue;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=["']?([^"'\n]*)["']?/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

const APPLY = process.argv.includes("--apply");

const JSONB_COLS = new Set([
  "images",
  "vrm_images",
  "photo_urls",
  "photo_alt_texts",
  "amenities",
  "filtered_amenities",
  "categories",
  "prop_categories",
  "tags",
  "reviews",
  "propdescription",
  "showcase_images_json",
]);

type CmsRow = Record<string, any>;

function compactName(value: unknown) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function partnerKey(value: unknown) {
  return String(value || "")
    .toLowerCase()
    .replace(/\s+vacation\s+rentals?\s*$/i, "")
    .replace(/[^a-z0-9]+/g, "");
}

function asUrlList(value: unknown): string[] {
  if (value == null) return [];
  let parsed: unknown = value;
  if (typeof value === "string") {
    const t = value.trim();
    if (!t) return [];
    if (t.startsWith("[") || t.startsWith("{")) {
      try {
        parsed = JSON.parse(t);
      } catch {
        return [t];
      }
    } else return [t];
  }
  if (!Array.isArray(parsed)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    let url = "";
    if (typeof item === "string") url = item.trim();
    else if (item && typeof item === "object") {
      url = String((item as any).url || (item as any).src || "").trim();
    }
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

function textLen(value: unknown) {
  return String(value || "").trim().length;
}

function isTemplateAlt(alt: string) {
  const a = alt.trim();
  if (!a) return true;
  return (
    / — photo \d+$/i.test(a) ||
    /^Interior or exterior view of /i.test(a) ||
    /curated property photography \d+$/i.test(a)
  );
}

function altScore(value: unknown, galleryLen = 0) {
  const alts = asUrlList(value).length
    ? (Array.isArray(value) ? value : asUrlList(value)).map((a) => String(a ?? ""))
    : Array.isArray(value)
      ? value.map((a) => String(a ?? ""))
      : [];
  let custom = 0;
  let filled = 0;
  for (const alt of alts) {
    if (!String(alt || "").trim()) continue;
    filled += 1;
    if (!isTemplateAlt(String(alt))) custom += 2;
  }
  return custom * 10 + filled + Math.min(galleryLen, 0);
}

function statusRank(row: CmsRow) {
  const status = String(row.status ?? (row.active === false ? "inactive" : "active")).toLowerCase();
  if (status === "active" || status === "live") return 2;
  if (status === "draft") return 1;
  return 0;
}

function hasDestUrl(row: CmsRow) {
  const blob = `${row.url || ""} ${row.listing_url || ""} ${row.hundred_collection_url || ""}`.toLowerCase();
  return blob.includes("/destinations/");
}

function pickDestUrl(row: CmsRow): string | null {
  for (const key of ["url", "hundred_collection_url", "listing_url"] as const) {
    const v = String(row[key] || "").trim();
    if (v.toLowerCase().includes("/destinations/")) return v;
  }
  return null;
}

function imageCount(row: CmsRow) {
  return Math.max(
    asUrlList(row.images).length,
    asUrlList(row.photo_urls).length,
    asUrlList(row.vrm_images).length,
    row.property_image ? 1 : 0
  );
}

function scoreRow(row: CmsRow) {
  return (
    (String(row.id || "").startsWith("base44:") ? 40 : 0) +
    statusRank(row) * 20 +
    (hasDestUrl(row) ? 8 : 0) +
    Math.min(imageCount(row), 6) +
    Math.min(textLen(row.excerpt || row.short_summary) / 40, 3) +
    Math.min(textLen(row.text || row.description) / 200, 3) +
    (row.active === true ? 2 : 0)
  );
}

function preferString(keeper: unknown, donor: unknown) {
  const k = String(keeper ?? "").trim();
  const d = String(donor ?? "").trim();
  if (!k && d) return d;
  if (d && d.length > k.length * 1.25) return d;
  return k || d || null;
}

function mergeGallery(keeper: CmsRow, donors: CmsRow[]) {
  const ranked = [keeper, ...donors];
  const merged = asUrlList([
    ...ranked.flatMap((r) => asUrlList(r.images)),
    ...ranked.flatMap((r) => asUrlList(r.photo_urls)),
    ...ranked.flatMap((r) => asUrlList(r.vrm_images)),
    ...ranked.map((r) => r.property_image).filter(Boolean),
  ]);
  // Prefer order from the richest single source when equal-ish.
  const richest = [...ranked].sort((a, b) => imageCount(b) - imageCount(a))[0];
  const richestList = asUrlList(richest.images).length
    ? asUrlList(richest.images)
    : asUrlList(richest.photo_urls).length
      ? asUrlList(richest.photo_urls)
      : asUrlList(richest.vrm_images);
  const ordered =
    richestList.length >= Math.max(1, Math.floor(merged.length * 0.7))
      ? (() => {
          const seen = new Set(richestList);
          return [...richestList, ...merged.filter((u) => !seen.has(u))];
        })()
      : merged;

  const bestAltsRow = [...ranked].sort(
    (a, b) => altScore(b.photo_alt_texts, ordered.length) - altScore(a.photo_alt_texts, ordered.length)
  )[0];
  let alts = Array.isArray(bestAltsRow?.photo_alt_texts)
    ? bestAltsRow.photo_alt_texts.map((a: unknown) => String(a ?? ""))
    : [];
  if (alts.length && ordered.length && alts.length !== ordered.length) {
    // Keep alts aligned to ordered length when possible.
    if (alts.length > ordered.length) alts = alts.slice(0, ordered.length);
    else while (alts.length < ordered.length) alts.push("");
  }
  return { images: ordered, photo_alt_texts: alts };
}

function buildPatch(keeper: CmsRow, donors: CmsRow[]) {
  const patch: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
    synced_at: new Date().toISOString(),
    source: "base44",
  };

  const all = [keeper, ...donors];

  // Identity
  const b44 =
    all.map((r) => String(r.base44_property_id || "").trim()).find(Boolean) ||
    (String(keeper.id || "").startsWith("base44:") ? String(keeper.id).slice("base44:".length) : null);
  const sb = all.map((r) => String(r.supabase_property_id || "").trim()).find(Boolean) || null;
  if (b44) patch.base44_property_id = b44;
  if (sb) patch.supabase_property_id = sb;

  // Prefer destinations URL for public path; keep partner booking on vrm/listing.
  const dest = all.map(pickDestUrl).find(Boolean) || null;
  if (dest) {
    patch.url = dest;
    if (!String(keeper.hundred_collection_url || "").includes("/destinations/")) {
      patch.hundred_collection_url = dest;
    }
  }

  const vrm = all
    .map((r) => String(r.vrm_url || "").trim())
    .find((u) => u && !u.toLowerCase().includes("/destinations/"));
  if (vrm) patch.vrm_url = vrm;

  const listing = all
    .map((r) => String(r.listing_url || "").trim())
    .find((u) => u && !u.toLowerCase().includes("/destinations/"));
  if (listing) patch.listing_url = listing;
  else if (vrm) patch.listing_url = vrm;

  // Copy / SEO — take non-empty richer values
  for (const key of [
    "name",
    "property_name",
    "partner_name",
    "partner_id",
    "destination",
    "market",
    "address",
    "location_full",
    "location_city",
    "location_state",
    "location_country",
    "headline",
    "excerpt",
    "short_summary",
    "text",
    "description",
    "unique_feature",
    "unique_features",
    "why_onehundred",
    "why_100_collection",
    "best_fit_guest",
    "design_style_notes",
    "seo_title",
    "seo_description",
    "slug",
    "bedrooms",
    "bathrooms",
    "half_bathrooms",
    "sleeps",
    "occupancy",
    "house_type",
    "property_type",
    "pet_policy_url",
    "onboarding_status",
    "photography_status",
  ] as const) {
    let best = keeper[key];
    for (const d of donors) {
      best = preferString(best, d[key]);
    }
    if (best != null && String(best).trim() !== "") patch[key] = best;
  }

  // Geo
  for (const key of ["latitude", "longitude"] as const) {
    const cur = keeper[key];
    if (cur != null && cur !== "") continue;
    const donor = donors.find((d) => d[key] != null && d[key] !== "");
    if (donor) patch[key] = donor[key];
  }

  // Status: prefer active/live if any twin is active
  const bestStatus = [...all].sort((a, b) => statusRank(b) - statusRank(a))[0];
  if (bestStatus) {
    patch.status = bestStatus.status || (bestStatus.active === false ? "inactive" : "active");
    if (bestStatus.active != null) patch.active = bestStatus.active;
    else if (statusRank(bestStatus) >= 2) patch.active = true;
  }

  // Galleries + alts
  const { images, photo_alt_texts } = mergeGallery(keeper, donors);
  if (images.length) {
    patch.images = images;
    patch.vrm_images = images;
    patch.photo_urls = images;
    patch.property_image = images[0];
    patch.photo_count = String(images.length);
  }
  if (photo_alt_texts.some((a) => String(a || "").trim())) {
    patch.photo_alt_texts = photo_alt_texts;
  }

  // Taxonomies: prefer non-empty
  for (const key of [
    "amenities",
    "filtered_amenities",
    "categories",
    "prop_categories",
    "tags",
  ] as const) {
    const cur = asUrlList(keeper[key]);
    if (cur.length) continue;
    const donor = donors.find((d) => asUrlList(d[key]).length);
    if (donor) patch[key] = asUrlList(donor[key]);
  }

  return patch;
}

function sqlValue(column: string, value: unknown) {
  if (!JSONB_COLS.has(column)) return value;
  if (value == null) return null;
  return typeof value === "string" ? value : JSON.stringify(value);
}

async function main() {
  const { getNeonPool } = await import("../neon-db.js");
  const pool = getNeonPool();

  const { rows } = await pool.query(`SELECT * FROM cms.properties`);
  const bySb = new Map<string, CmsRow[]>();
  const byName = new Map<string, CmsRow[]>();

  for (const row of rows) {
    const sb = String(row.supabase_property_id || "").trim();
    if (sb) {
      const list = bySb.get(sb) || [];
      list.push(row);
      bySb.set(sb, list);
    }
    const key = `${partnerKey(row.partner_name)}::${compactName(row.name || row.property_name)}`;
    if (key.replace(/:/g, "")) {
      const list = byName.get(key) || [];
      list.push(row);
      byName.set(key, list);
    }
  }

  const groups: { key: string; kind: "sb" | "name"; rows: CmsRow[] }[] = [];
  const claimed = new Set<string>();

  for (const [sb, list] of bySb) {
    if (list.length < 2) continue;
    for (const r of list) claimed.add(r.id);
    groups.push({ key: `sb:${sb}`, kind: "sb", rows: list });
  }

  // Name+partner fallback only for unclaimed multi-rows (rare orphans).
  for (const [key, list] of byName) {
    const fresh = list.filter((r) => !claimed.has(r.id));
    if (fresh.length < 2) continue;
    // Require at least one base44 + one supabase to avoid collapsing unrelated same-name listings.
    const hasB44 = fresh.some((r) => String(r.id).startsWith("base44:"));
    const hasSb = fresh.some((r) => String(r.id).startsWith("supabase:"));
    if (!(hasB44 && hasSb)) continue;
    for (const r of fresh) claimed.add(r.id);
    groups.push({ key: `name:${key}`, kind: "name", rows: fresh });
  }

  const report: any[] = [];
  let updated = 0;
  let deleted = 0;
  let skipped = 0;

  for (const group of groups) {
    const ranked = [...group.rows].sort((a, b) => scoreRow(b) - scoreRow(a));
    let keeper = ranked.find((r) => String(r.id).startsWith("base44:")) || ranked[0];
    // Prefer highest-scoring base44 when multiple exist.
    const base44Candidates = ranked.filter((r) => String(r.id).startsWith("base44:"));
    if (base44Candidates.length) keeper = base44Candidates[0];

    const donors = group.rows.filter((r) => r.id !== keeper.id);
    if (!donors.length) {
      skipped += 1;
      continue;
    }

    const patch = buildPatch(keeper, donors);
    const deleteIds = donors.map((d) => d.id);

    report.push({
      key: group.key,
      kind: group.kind,
      keep: keeper.id,
      delete: deleteIds,
      name: keeper.name || keeper.property_name,
      partner: keeper.partner_name,
      score_keep: scoreRow(keeper),
      patch_keys: Object.keys(patch),
      dest_url: patch.url || null,
      images: Array.isArray(patch.images) ? (patch.images as string[]).length : null,
    });

    if (!APPLY) continue;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const keys = Object.keys(patch);
      if (keys.length) {
        const sets = keys
          .map((k, i) =>
            JSONB_COLS.has(k) ? `"${k}" = $${i + 2}::jsonb` : `"${k}" = $${i + 2}`
          )
          .join(", ");
        await client.query(`UPDATE cms.properties SET ${sets} WHERE id = $1`, [
          keeper.id,
          ...keys.map((k) => sqlValue(k, patch[k])),
        ]);
        updated += 1;
      }
      const del = await client.query(`DELETE FROM cms.properties WHERE id = ANY($1::text[])`, [
        deleteIds,
      ]);
      deleted += del.rowCount || 0;
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  // Rekey lone supabase:* rows that already have a base44_property_id or a matching base44.property.
  const { rows: loneSb } = await pool.query(
    `SELECT c.*
     FROM cms.properties c
     WHERE c.id LIKE 'supabase:%'
       AND NOT EXISTS (
         SELECT 1 FROM cms.properties b
         WHERE b.id LIKE 'base44:%'
           AND NULLIF(b.supabase_property_id,'') IS NOT NULL
           AND b.supabase_property_id = c.supabase_property_id
       )`
  );

  let rekeyed = 0;
  for (const row of loneSb) {
    let b44 = String(row.base44_property_id || "").trim();
    if (!b44 && row.supabase_property_id) {
      const { rows: hit } = await pool.query(
        `SELECT id FROM base44.property
         WHERE data->>'supabase_property_id' = $1
         ORDER BY CASE WHEN lower(coalesce(data->>'status','')) IN ('active','live') THEN 0 ELSE 1 END
         LIMIT 1`,
        [String(row.supabase_property_id)]
      );
      b44 = hit[0]?.id || "";
    }
    if (!b44) continue;
    const newId = `base44:${b44}`;
    const { rows: clash } = await pool.query(`SELECT id FROM cms.properties WHERE id = $1`, [newId]);
    if (clash[0]) {
      // base44 row already exists separately without matching sb — merge then delete supabase.
      report.push({
        key: `rekey-clash:${row.id}`,
        kind: "rekey",
        keep: newId,
        delete: [row.id],
        name: row.name || row.property_name,
      });
      if (APPLY) {
        const { rows: full } = await pool.query(`SELECT * FROM cms.properties WHERE id = $1`, [newId]);
        const keeper = full[0];
        if (!keeper) continue;
        const merged = buildPatch(keeper, [row]);
        const keys = Object.keys(merged);
        const sets = keys
          .map((k, i) =>
            JSONB_COLS.has(k) ? `"${k}" = $${i + 2}::jsonb` : `"${k}" = $${i + 2}`
          )
          .join(", ");
        await pool.query(`UPDATE cms.properties SET ${sets} WHERE id = $1`, [
          newId,
          ...keys.map((k) => sqlValue(k, merged[k])),
        ]);
        await pool.query(`DELETE FROM cms.properties WHERE id = $1`, [row.id]);
        updated += 1;
        deleted += 1;
        rekeyed += 1;
      }
      continue;
    }

    report.push({
      key: `rekey:${row.id}`,
      kind: "rekey",
      keep: newId,
      delete: [row.id],
      name: row.name || row.property_name,
      partner: row.partner_name,
    });
    if (!APPLY) continue;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Insert canonical id from existing row, then delete old.
      const cols = Object.keys(row).filter((k) => k !== "id");
      await client.query(
        `INSERT INTO cms.properties (id, ${cols.map((c) => `"${c}"`).join(", ")})
         SELECT $1, ${cols.map((c) => `"${c}"`).join(", ")}
         FROM cms.properties WHERE id = $2`,
        [newId, row.id]
      );
      await client.query(
        `UPDATE cms.properties
         SET base44_property_id = $2, source = 'base44', updated_at = now(), synced_at = now()
         WHERE id = $1`,
        [newId, b44]
      );
      await client.query(`DELETE FROM cms.properties WHERE id = $1`, [row.id]);
      await client.query("COMMIT");
      rekeyed += 1;
      deleted += 1;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  const outDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp");
  mkdirSync(outDir, { recursive: true });
  const outPath = resolve(outDir, "cms-property-twin-consolidate.json");
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        apply: APPLY,
        groups: groups.length,
        report_count: report.length,
        updated,
        deleted,
        rekeyed,
        skipped,
        sample: report.slice(0, 25),
        report,
      },
      null,
      2
    )
  );

  const { rows: after } = await pool.query(`
    SELECT
      count(*)::int AS total,
      count(*) FILTER (WHERE id LIKE 'base44:%')::int AS base44_rows,
      count(*) FILTER (WHERE id LIKE 'supabase:%')::int AS supabase_rows,
      (
        SELECT count(*)::int FROM (
          SELECT supabase_property_id
          FROM cms.properties
          WHERE NULLIF(supabase_property_id,'') IS NOT NULL
          GROUP BY 1 HAVING count(*) > 1
        ) d
      ) AS remaining_sb_dupe_groups
    FROM cms.properties
  `);

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        groups: groups.length,
        would_update_or_updated: APPLY ? updated : report.filter((r) => r.kind !== "rekey" || true).length,
        deleted: APPLY ? deleted : report.reduce((n, r) => n + (r.delete?.length || 0), 0),
        rekeyed: APPLY ? rekeyed : report.filter((r) => r.kind === "rekey").length,
        report_path: outPath,
        counts: after[0],
      },
      null,
      2
    )
  );

  await pool.end?.();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
