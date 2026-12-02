/**
 * Backfill missing photo_alt_texts for active Base44 properties (and sync CMS).
 * Usage: node scripts/backfill-photo-alt-texts.mjs
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

for (const file of [".env.local", ".env"]) {
  const p = path.join(root, file);
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    const k = line.slice(0, i).trim();
    if (process.env[k] === undefined) {
      process.env[k] = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
    }
  }
}

function asStringArray(value) {
  if (!Array.isArray(value)) return [];
  return value.map((v) => (v == null ? "" : String(v)));
}

function contextualAlt(index, { name, market, type }) {
  const n = index + 1;
  const variants = market
    ? [
        `${name}, a luxury ${type} in ${market} — photo ${n}`,
        `${name} vacation rental in ${market} (image ${n})`,
        `Interior or exterior view of ${name} in ${market}`,
        `${name} in ${market} — curated property photography ${n}`,
      ]
    : [
        `${name}, a luxury ${type} — photo ${n}`,
        `${name} vacation rental (image ${n})`,
        `Interior or exterior view of ${name}`,
        `${name} — curated property photography ${n}`,
      ];
  return variants[index % variants.length];
}

function needsAlt(existing) {
  return !String(existing || "").trim();
}

async function syncCms(pool, row, photoUrls, alts) {
  const base44Id = String(row.id);
  const sbId = row.data?.supabase_property_id
    ? String(row.data.supabase_property_id)
    : null;
  const ids = [
    `base44:${base44Id}`,
    base44Id,
    sbId ? `supabase:${sbId}` : null,
    sbId,
  ].filter(Boolean);

  await pool.query(
    `UPDATE cms.properties
     SET photo_urls = $2::jsonb,
         photo_alt_texts = $3::jsonb,
         images = COALESCE(images, $2::jsonb),
         updated_at = NOW(),
         synced_at = NOW()
     WHERE id = ANY($1::text[])
        OR base44_property_id = ANY($1::text[])
        OR supabase_property_id = ANY($1::text[])`,
    [ids, JSON.stringify(photoUrls), JSON.stringify(alts)]
  );
}

async function ensureOne(pool, id) {
  const { rows } = await pool.query(
    `SELECT id, data FROM base44.property WHERE id = $1 LIMIT 1`,
    [id]
  );
  if (!rows[0]) return { error: "not found" };
  const data = rows[0].data && typeof rows[0].data === "object" ? rows[0].data : {};
  const photoUrls = asStringArray(data.photo_urls).filter(Boolean);
  if (!photoUrls.length) return { filled: 0, total: 0 };

  const existing = asStringArray(data.photo_alt_texts);
  const alts = photoUrls.map((_, i) => String(existing[i] || "").trim());
  const meta = {
    name: String(data.property_name || "Property").trim() || "Property",
    market: String(data.market || data.location_full || data.location_city || "").trim(),
    type: String(data.property_type || "home").trim().toLowerCase() || "home",
  };

  let filled = 0;
  for (let i = 0; i < photoUrls.length; i++) {
    if (!needsAlt(alts[i])) continue;
    alts[i] = contextualAlt(i, meta);
    filled += 1;
  }

  if (filled > 0) {
    await pool.query(
      `UPDATE base44.property
       SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb,
           updated_date = NOW()
       WHERE id = $1`,
      [
        rows[0].id,
        JSON.stringify({
          photo_alt_texts: alts,
          updated_date: new Date().toISOString(),
        }),
      ]
    );
    try {
      await syncCms(pool, { id: rows[0].id, data }, photoUrls, alts);
    } catch (e) {
      console.warn("cms sync failed", rows[0].id, e?.message || e);
    }
  }

  return { filled, total: photoUrls.length };
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 4,
});

const { rows } = await pool.query(`
  SELECT id, data->>'property_name' AS name
  FROM base44.property
  WHERE COALESCE(data->>'status','') = 'active'
    AND (data->>'archived_at' IS NULL OR data->>'archived_at' IN ('','null'))
    AND jsonb_array_length(COALESCE(data->'photo_urls','[]'::jsonb)) > 0
    AND (
      data->'photo_alt_texts' IS NULL
      OR jsonb_typeof(data->'photo_alt_texts') <> 'array'
      OR jsonb_array_length(COALESCE(data->'photo_alt_texts','[]'::jsonb))
         < jsonb_array_length(data->'photo_urls')
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(COALESCE(data->'photo_alt_texts','[]'::jsonb)) t(v)
        WHERE trim(v) = ''
      )
    )
  ORDER BY updated_date DESC NULLS LAST
`);

console.log(`Backfilling ${rows.length} active property rows with missing alts...`);
let ok = 0;
let failed = 0;
let filledTotal = 0;
const errors = [];

for (let i = 0; i < rows.length; i++) {
  const r = rows[i];
  try {
    const out = await ensureOne(pool, r.id);
    if (out.error) {
      failed += 1;
      errors.push({ id: r.id, name: r.name, error: out.error });
    } else {
      ok += 1;
      filledTotal += Number(out.filled || 0);
    }
  } catch (e) {
    failed += 1;
    errors.push({ id: r.id, name: r.name, error: e?.message || String(e) });
  }
  if ((i + 1) % 75 === 0 || i === rows.length - 1) {
    console.log(`  ${i + 1}/${rows.length} ok=${ok} failed=${failed} filled=${filledTotal}`);
  }
}

console.log(JSON.stringify({ ok, failed, filledTotal, errorSample: errors.slice(0, 15) }, null, 2));
await pool.end();
