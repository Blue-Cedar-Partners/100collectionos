/**
 * Copy Supabase storage images into Vercel Blob and rewrite Neon/portal URL
 * fields so the portal and live site reference Blob instead of Supabase.
 *
 * Usage:
 *   node scripts/migrate-supabase-images-to-blob.mjs [--dry-run] [--limit=N]
 *     [--only=cms-properties|propertiesbase44|base44|all]
 *     [--active-only]
 *
 * Resume-safe: persists URL map to scripts/.supabase-to-blob-map.json
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { put } from "@vercel/blob";
import pg from "pg";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAP_PATH = join(root, "scripts/.supabase-to-blob-map.json");

function loadEnvFile(path) {
  try {
    const text = readFileSync(path, "utf8");
    for (const line of text.split("\n")) {
      if (!line || line.startsWith("#") || !line.includes("=")) continue;
      const i = line.indexOf("=");
      const key = line.slice(0, i).trim();
      let value = line.slice(i + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
  } catch {
    // optional
  }
}

loadEnvFile(join(root, ".env.local"));
loadEnvFile(join(root, ".env"));
loadEnvFile(join(root, "../hundred2024/.env.local"));
loadEnvFile(join(root, "../hundred2024/.env"));

const dbUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
const blobToken = process.env.BLOB_READ_WRITE_TOKEN;
const SITE_MEDIA_HOST = "fzofopsjpstovgboiyfa.supabase.co";
const BASE44_HOST = "mjrzhxcggwpfklssofic.supabase.co";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const activeOnly = args.includes("--active-only");
/** Skip uploads; rewrite DB rows from scripts/.supabase-to-blob-map.json only. */
const rewriteOnly = args.includes("--rewrite-only");
const limitArg = args.find((a) => a.startsWith("--limit="));
const limit = limitArg ? Number(limitArg.split("=")[1]) : null;
const onlyArg = args.find((a) => a.startsWith("--only="));
const only = (onlyArg?.split("=")[1] || "all").toLowerCase();

const MAX_BYTES = 15 * 1024 * 1024;
const CONCURRENCY = 6;

if (!dbUrl) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}
if (!blobToken && !dryRun) {
  console.error("BLOB_READ_WRITE_TOKEN is required");
  process.exit(1);
}

function isSupabase(url) {
  return /supabase\.co\/storage/i.test(String(url || ""));
}
function isVercelBlob(url) {
  return /blob\.vercel-storage\.com/i.test(String(url || ""));
}
function stripQuery(url) {
  return String(url || "").trim().split("?")[0].split("#")[0];
}
function isBrokenPlaceholder(url) {
  const u = String(url || "").trim();
  if (!u || u.toLowerCase() === "null" || u.toLowerCase() === "undefined") return true;
  return /\/(?:images\/)?(?:null|undefined)(?:\?|#|$)/i.test(u);
}

/** Prefer site media host when Base44 project host has no images bucket. */
function normalizeSupabaseFetchUrl(url) {
  const raw = stripQuery(url);
  if (!raw) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.hostname === BASE44_HOST && parsed.pathname.includes("/storage/v1/object/public/")) {
      parsed.hostname = SITE_MEDIA_HOST;
      // Older writes sometimes omit the images/ bucket segment.
      parsed.pathname = parsed.pathname.replace(
        /(\/storage\/v1\/object\/public\/)([^/?#]+\.(?:jpe?g|png|webp|gif))$/i,
        "$1images/$2"
      );
      return parsed.toString();
    }
    return parsed.toString();
  } catch {
    return raw;
  }
}

function sniffImageType(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return "image/png";
  }
  if (buffer.length >= 6) {
    const gif = buffer.toString("ascii", 0, 6);
    if (gif === "GIF87a" || gif === "GIF89a") return "image/gif";
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  return "image/jpeg";
}

function extForType(contentType) {
  return (
    {
      "image/jpeg": "jpg",
      "image/jpg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
      "image/gif": "gif",
      "image/avif": "avif",
    }[contentType] || "jpg"
  );
}

function loadMap() {
  if (!existsSync(MAP_PATH)) return {};
  try {
    return JSON.parse(readFileSync(MAP_PATH, "utf8"));
  } catch {
    return {};
  }
}

let mapDirty = false;
let mapSaveTimer = null;
const urlMap = loadMap();

function persistMapSoon() {
  mapDirty = true;
  if (mapSaveTimer) return;
  mapSaveTimer = setTimeout(() => {
    mapSaveTimer = null;
    if (!mapDirty || dryRun) return;
    writeFileSync(MAP_PATH, JSON.stringify(urlMap));
    mapDirty = false;
  }, 5000);
}

function persistMapNow() {
  if (mapSaveTimer) {
    clearTimeout(mapSaveTimer);
    mapSaveTimer = null;
  }
  if (dryRun) return;
  writeFileSync(MAP_PATH, JSON.stringify(urlMap));
  mapDirty = false;
}

let uploaded = 0;
let reused = 0;
let failed = 0;
let skippedBroken = 0;

async function downloadImage(url) {
  const candidates = [normalizeSupabaseFetchUrl(url)];
  const raw = stripQuery(url);
  if (candidates[0] !== raw) candidates.push(raw);

  let lastErr = null;
  for (const candidate of candidates) {
    try {
      const res = await fetch(candidate, {
        headers: {
          "User-Agent": "100CollectionSupabaseToBlob/1.0",
          Accept: "image/*,*/*;q=0.8",
        },
        redirect: "follow",
        signal: AbortSignal.timeout(45000),
      });
      if (!res.ok) {
        lastErr = new Error(`download ${res.status}`);
        continue;
      }
      const buffer = Buffer.from(await res.arrayBuffer());
      if (!buffer.length) {
        lastErr = new Error("empty image");
        continue;
      }
      if (buffer.length > MAX_BYTES) {
        lastErr = new Error(`image too large (${buffer.length})`);
        continue;
      }
      const headerType = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      const contentType = headerType.startsWith("image/") ? headerType : sniffImageType(buffer);
      if (!contentType.startsWith("image/")) {
        lastErr = new Error(`not an image (${contentType})`);
        continue;
      }
      return { buffer, contentType };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("download failed");
}

async function migrateUrl(sourceUrl) {
  const key = stripQuery(sourceUrl);
  if (!key || !isSupabase(key)) return null;
  if (isBrokenPlaceholder(key)) {
    skippedBroken += 1;
    return null;
  }
  if (urlMap[key]) {
    reused += 1;
    return urlMap[key];
  }
  // Also hit if only the Base44-host variant was mapped earlier.
  const normalizedKey = stripQuery(normalizeSupabaseFetchUrl(key));
  if (normalizedKey !== key && urlMap[normalizedKey]) {
    reused += 1;
    urlMap[key] = urlMap[normalizedKey];
    persistMapSoon();
    return urlMap[key];
  }

  if (dryRun) {
    const fake = `https://dry-run.blob.vercel-storage.com/supabase-migrate/${createHash("sha1").update(key).digest("hex").slice(0, 10)}.jpg`;
    urlMap[key] = fake;
    uploaded += 1;
    return fake;
  }

  const { buffer, contentType } = await downloadImage(key);
  const hash = createHash("sha1").update(buffer).digest("hex").slice(0, 12);
  const ext = extForType(contentType);
  const pathname = `supabase-migrate/${hash}.${ext}`;
  const blob = await put(pathname, buffer, {
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType,
    token: blobToken,
  });
  urlMap[key] = blob.url;
  if (normalizedKey !== key) urlMap[normalizedKey] = blob.url;
  uploaded += 1;
  persistMapSoon();
  if (uploaded % 50 === 0) {
    console.log(`  … uploaded ${uploaded} (map ${Object.keys(urlMap).length}, reused ${reused}, failed ${failed})`);
    persistMapNow();
  }
  return blob.url;
}

async function mapPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length || 1) }, () => worker()));
  return results;
}

function collectSupabaseUrls(value, into = new Set()) {
  if (!value) return into;
  if (typeof value === "string") {
    if (isSupabase(value) && !isBrokenPlaceholder(value)) into.add(stripQuery(value));
    return into;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectSupabaseUrls(item, into);
    return into;
  }
  if (typeof value === "object") {
    // Common shapes: { url }, { public_url }, nested galleries
    for (const v of Object.values(value)) collectSupabaseUrls(v, into);
  }
  return into;
}

function rewriteValue(value, mapped) {
  if (value == null) return value;
  if (typeof value === "string") {
    if (isBrokenPlaceholder(value)) return value;
    const key = stripQuery(value);
    if (mapped.has(key)) return mapped.get(key);
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => rewriteValue(v, mapped));
  if (typeof value === "object") {
    const out = Array.isArray(value) ? [] : {};
    for (const [k, v] of Object.entries(value)) out[k] = rewriteValue(v, mapped);
    return out;
  }
  return value;
}

async function migrateStringSet(urls) {
  const mapped = new Map();
  // Seed from on-disk resume map so rewrite-only / reconnects work.
  for (const [src, dest] of Object.entries(urlMap)) {
    if (isSupabase(src) && isVercelBlob(dest)) mapped.set(stripQuery(src), dest);
  }
  if (rewriteOnly) return mapped;

  const list = [...urls];
  await mapPool(list, CONCURRENCY, async (url) => {
    try {
      const blob = await migrateUrl(url);
      if (blob) mapped.set(stripQuery(url), blob);
    } catch (err) {
      failed += 1;
      if (failed <= 20 || failed % 50 === 0) {
        console.error(`✗ ${url}:`, err?.message || err);
      }
    }
  });
  return mapped;
}

function makeClient() {
  const client = new pg.Client({
    connectionString: dbUrl,
    ssl: { rejectUnauthorized: false },
  });
  // Prevent idle Neon disconnects from crashing the process mid-upload.
  client.on("error", (err) => {
    console.warn("[pg] client error (will reconnect):", err?.message || err);
  });
  return client;
}

async function withDb(fn) {
  const client = makeClient();
  await client.connect();
  try {
    return await fn(client);
  } finally {
    try {
      await client.end();
    } catch {
      // ignore
    }
  }
}

async function migrateCmsProperties() {
  if (only !== "all" && only !== "cms-properties") return;
  console.log("\n== cms.properties ==");
  const where = activeOnly
    ? `WHERE COALESCE(active, true) = true AND archived_at IS NULL
         AND (property_image ILIKE '%supabase.co%' OR images::text ILIKE '%supabase.co%'
              OR photo_urls::text ILIKE '%supabase.co%' OR vrm_images::text ILIKE '%supabase.co%')`
    : `WHERE property_image ILIKE '%supabase.co%' OR images::text ILIKE '%supabase.co%'
         OR photo_urls::text ILIKE '%supabase.co%' OR vrm_images::text ILIKE '%supabase.co%'`;

  const list = await withDb(async (client) => {
    const { rows } = await client.query(`
      SELECT id, name, property_image, images, photo_urls, vrm_images
      FROM cms.properties
      ${where}
      ORDER BY name NULLS LAST, id
    `);
    return Number.isFinite(limit) && limit > 0 ? rows.slice(0, limit) : rows;
  });
  console.log(`rows: ${list.length}`);

  // Phase 1: collect + upload unique URLs (skipped when --rewrite-only)
  const all = new Set();
  for (const row of list) {
    collectSupabaseUrls(row.property_image, all);
    collectSupabaseUrls(row.images, all);
    collectSupabaseUrls(row.photo_urls, all);
    collectSupabaseUrls(row.vrm_images, all);
  }
  console.log(`unique supabase urls: ${all.size}`);
  const mapped = await migrateStringSet(all);
  console.log(`mapped: ${mapped.size}${rewriteOnly ? " (from disk map)" : ""}`);
  persistMapNow();

  if (dryRun) return;

  // Phase 2: fresh DB connection for rewrites (upload phase can take hours).
  let updated = 0;
  await withDb(async (client) => {
    for (const row of list) {
      const property_image = rewriteValue(row.property_image, mapped);
      const images = rewriteValue(row.images, mapped);
      const photo_urls = rewriteValue(row.photo_urls, mapped);
      const vrm_images = rewriteValue(row.vrm_images, mapped);
      const changed =
        property_image !== row.property_image ||
        JSON.stringify(images) !== JSON.stringify(row.images) ||
        JSON.stringify(photo_urls) !== JSON.stringify(row.photo_urls) ||
        JSON.stringify(vrm_images) !== JSON.stringify(row.vrm_images);
      if (!changed) continue;
      await client.query(
        `UPDATE cms.properties
         SET property_image = $2,
             images = $3::jsonb,
             photo_urls = $4::jsonb,
             vrm_images = $5::jsonb,
             updated_at = now(),
             synced_at = now()
         WHERE id = $1`,
        [
          row.id,
          property_image,
          images == null ? null : JSON.stringify(images),
          photo_urls == null ? null : JSON.stringify(photo_urls),
          vrm_images == null ? null : JSON.stringify(vrm_images),
        ]
      );
      updated += 1;
      if (updated % 100 === 0) console.log(`  … updated ${updated}/${list.length} rows`);
    }
  });
  console.log(`cms.properties rows updated: ${updated}`);
}

async function migratePropertiesBase44(client) {
  if (only !== "all" && only !== "propertiesbase44") return;
  console.log("\n== supabase.propertiesbase44 ==");
  const { rows } = await client.query(`
    SELECT id, row_id, name, property_image, images, vrm_images
    FROM supabase.propertiesbase44
    WHERE property_image ILIKE '%supabase.co%'
       OR images::text ILIKE '%supabase.co%'
       OR vrm_images::text ILIKE '%supabase.co%'
    ORDER BY name NULLS LAST
  `);
  let list = rows;
  if (Number.isFinite(limit) && limit > 0) list = list.slice(0, limit);
  console.log(`rows: ${list.length}`);

  const all = new Set();
  for (const row of list) {
    collectSupabaseUrls(row.property_image, all);
    collectSupabaseUrls(row.images, all);
    collectSupabaseUrls(row.vrm_images, all);
  }
  console.log(`unique supabase urls: ${all.size}`);
  const mapped = await migrateStringSet(all);
  if (dryRun) return;

  let updated = 0;
  for (const row of list) {
    const property_image = rewriteValue(row.property_image, mapped);
    const images = rewriteValue(row.images, mapped);
    const vrm_images = rewriteValue(row.vrm_images, mapped);
    const changed =
      property_image !== row.property_image ||
      JSON.stringify(images) !== JSON.stringify(row.images) ||
      JSON.stringify(vrm_images) !== JSON.stringify(row.vrm_images);
    if (!changed) continue;
    await client.query(
      `UPDATE supabase.propertiesbase44
       SET property_image = $2,
           images = $3::jsonb,
           vrm_images = $4::jsonb,
           imported_at = now()
       WHERE id = $1 OR row_id::text = $1`,
      [
        String(row.id || row.row_id),
        property_image,
        images == null ? null : JSON.stringify(images),
        vrm_images == null ? null : JSON.stringify(vrm_images),
      ]
    );
    updated += 1;
    if (updated % 100 === 0) console.log(`  … updated ${updated}/${list.length} rows`);
  }
  console.log(`propertiesbase44 rows updated: ${updated}`);
}

async function migrateBase44PropertyJson(client) {
  if (only !== "all" && only !== "base44") return;
  console.log("\n== base44.property (JSON data image fields) ==");
  const { rows } = await client.query(`
    SELECT id, data
    FROM base44.property
    WHERE data::text ILIKE '%supabase.co/storage%'
  `);
  let list = rows;
  if (Number.isFinite(limit) && limit > 0) list = list.slice(0, limit);
  console.log(`rows: ${list.length}`);

  const all = new Set();
  for (const row of list) {
    const data = typeof row.data === "string" ? JSON.parse(row.data) : row.data;
    collectSupabaseUrls(data?.property_image, all);
    collectSupabaseUrls(data?.images, all);
    collectSupabaseUrls(data?.photo_urls, all);
    collectSupabaseUrls(data?.vrm_images, all);
    collectSupabaseUrls(data?.gallery, all);
  }
  console.log(`unique supabase urls: ${all.size}`);
  const mapped = await migrateStringSet(all);
  if (dryRun) return;

  let updated = 0;
  for (const row of list) {
    const data = typeof row.data === "string" ? JSON.parse(row.data) : { ...(row.data || {}) };
    const next = { ...data };
    let changed = false;
    for (const key of ["property_image", "images", "photo_urls", "vrm_images", "gallery"]) {
      if (next[key] === undefined) continue;
      const rewritten = rewriteValue(next[key], mapped);
      if (JSON.stringify(rewritten) !== JSON.stringify(next[key])) {
        next[key] = rewritten;
        changed = true;
      }
    }
    if (!changed) continue;
    await client.query(
      `UPDATE base44.property
       SET data = $2::jsonb, updated_date = NOW()
       WHERE id = $1`,
      [row.id, JSON.stringify(next)]
    );
    updated += 1;
  }
  console.log(`base44.property rows updated: ${updated}`);
}

async function summary(client) {
  const { rows } = await client.query(`
    SELECT
      (SELECT count(*) FROM cms.properties WHERE COALESCE(active,true)=true AND archived_at IS NULL
        AND (property_image ILIKE '%supabase.co%' OR images::text ILIKE '%supabase.co%' OR photo_urls::text ILIKE '%supabase.co%'))::int AS cms_active_supabase,
      (SELECT count(*) FROM cms.properties WHERE property_image ILIKE '%supabase.co%' OR images::text ILIKE '%supabase.co%')::int AS cms_any_supabase,
      (SELECT count(*) FROM supabase.propertiesbase44 WHERE property_image ILIKE '%supabase.co%' OR images::text ILIKE '%supabase.co%')::int AS sb_supabase,
      (SELECT count(*) FROM cms.properties WHERE COALESCE(active,true)=true AND archived_at IS NULL
        AND (property_image ILIKE '%blob.vercel%' OR images::text ILIKE '%blob.vercel%'))::int AS cms_active_blob
  `);
  return rows[0];
}

async function main() {
  console.log(
    `Migrate Supabase → Blob (${dryRun ? "dry-run" : "live"}, only=${only}${activeOnly ? ", active-only" : ""}${rewriteOnly ? ", rewrite-only" : ""})`
  );
  console.log(`Existing map entries: ${Object.keys(urlMap).length}`);
  console.log("Before:", await withDb((client) => summary(client)));

  await migrateCmsProperties();
  persistMapNow();

  if (only === "all" || only === "propertiesbase44") {
    await withDb(async (client) => {
      await migratePropertiesBase44(client);
    });
    persistMapNow();
  }
  if (only === "all" || only === "base44") {
    await withDb(async (client) => {
      await migrateBase44PropertyJson(client);
    });
    persistMapNow();
  }

  console.log("\nDone.", {
    uploaded,
    reused,
    failed,
    skippedBroken,
    mapSize: Object.keys(urlMap).length,
    dryRun,
    rewriteOnly,
  });
  console.log("After:", await withDb((client) => summary(client)));
}

main().catch((err) => {
  console.error(err);
  try {
    persistMapNow();
  } catch {
    // ignore
  }
  process.exit(1);
});
