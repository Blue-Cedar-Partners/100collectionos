/**
 * Copy every non–Vercel Blob property image URL into Blob and rewrite
 * cms.properties fields so the live site / portal only reference Blob.
 *
 * Covers partner CDNs (Streamline, Guesty, SVR, TrackHS, LiveRez, Base44, …),
 * leftover Sanity/Supabase URLs, and any other http(s) image host.
 *
 * Usage:
 *   node scripts/migrate-property-images-to-blob.mjs [--dry-run] [--limit=N]
 *     [--active-only] [--rewrite-only] [--destination=wailea]
 *
 * Resume-safe: scripts/.property-images-to-blob-map.json
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { put } from "@vercel/blob";
import pg from "pg";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAP_PATH = join(root, "scripts/.property-images-to-blob-map.json");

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

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const activeOnly = args.includes("--active-only");
const rewriteOnly = args.includes("--rewrite-only");
const limitArg = args.find((a) => a.startsWith("--limit="));
const limit = limitArg ? Number(limitArg.split("=")[1]) : null;
const destinationArg = args.find((a) => a.startsWith("--destination="));
const destinationNeedle = destinationArg
  ? destinationArg.split("=").slice(1).join("=").trim().toLowerCase()
  : "";

/** Partner originals can exceed the portal's 15MB upload cap; Blob allows larger. */
const MAX_BYTES = 40 * 1024 * 1024;
const CONCURRENCY = 8;

if (!dbUrl) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}
if (!blobToken && !dryRun) {
  console.error("BLOB_READ_WRITE_TOKEN is required");
  process.exit(1);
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
function normalizeHttpUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  if (raw.startsWith("//")) return `https:${raw}`;
  return raw;
}
function isMigratableImageUrl(url) {
  const raw = normalizeHttpUrl(url);
  if (!raw || isBrokenPlaceholder(raw) || isVercelBlob(raw)) return false;
  return /^https?:\/\//i.test(raw);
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

function writeMapSafe() {
  if (dryRun) return;
  try {
    writeFileSync(MAP_PATH, JSON.stringify(urlMap));
    mapDirty = false;
  } catch (err) {
    console.warn("[map] persist failed:", err?.message || err);
  }
}

function persistMapSoon() {
  mapDirty = true;
  if (mapSaveTimer) return;
  mapSaveTimer = setTimeout(() => {
    mapSaveTimer = null;
    if (!mapDirty || dryRun) return;
    writeMapSafe();
  }, 5000);
}

function persistMapNow() {
  if (mapSaveTimer) {
    clearTimeout(mapSaveTimer);
    mapSaveTimer = null;
  }
  writeMapSafe();
}

let uploaded = 0;
let reused = 0;
let failed = 0;
let skippedBroken = 0;

async function downloadImage(url) {
  const candidate = normalizeHttpUrl(stripQuery(url));
  const res = await fetch(candidate, {
    headers: {
      "User-Agent": "100CollectionPropertyImagesToBlob/1.0",
      Accept: "image/*,*/*;q=0.8",
      Referer: "https://the100collection.com/",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) throw new Error(`download ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error("empty image");
  if (buffer.length > MAX_BYTES) throw new Error(`image too large (${buffer.length})`);
  const headerType = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const contentType = headerType.startsWith("image/") ? headerType : sniffImageType(buffer);
  if (!contentType.startsWith("image/")) throw new Error(`not an image (${contentType})`);
  return { buffer, contentType };
}

async function migrateUrl(sourceUrl) {
  const key = stripQuery(normalizeHttpUrl(sourceUrl));
  if (!isMigratableImageUrl(key)) {
    if (isBrokenPlaceholder(key)) skippedBroken += 1;
    return null;
  }
  if (urlMap[key]) {
    reused += 1;
    return urlMap[key];
  }

  if (dryRun) {
    const fake = `https://dry-run.blob.vercel-storage.com/property-migrate/${createHash("sha1").update(key).digest("hex").slice(0, 10)}.jpg`;
    urlMap[key] = fake;
    uploaded += 1;
    return fake;
  }

  const { buffer, contentType } = await downloadImage(key);
  const hash = createHash("sha1").update(buffer).digest("hex").slice(0, 16);
  const ext = extForType(contentType);
  const pathname = `property-migrate/${hash}.${ext}`;
  const blob = await put(pathname, buffer, {
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType,
    token: blobToken,
  });
  urlMap[key] = blob.url;
  uploaded += 1;
  persistMapSoon();
  if (uploaded % 50 === 0) {
    console.log(
      `  … uploaded ${uploaded} (map ${Object.keys(urlMap).length}, reused ${reused}, failed ${failed})`
    );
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
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length || 1) }, () => worker())
  );
  return results;
}

function collectUrls(value, into = new Set()) {
  if (!value) return into;
  if (typeof value === "string") {
    if (isMigratableImageUrl(value)) into.add(stripQuery(normalizeHttpUrl(value)));
    return into;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectUrls(item, into);
    return into;
  }
  if (typeof value === "object") {
    for (const v of Object.values(value)) collectUrls(v, into);
  }
  return into;
}

function rewriteValue(value, mapped) {
  if (value == null) return value;
  if (typeof value === "string") {
    if (isBrokenPlaceholder(value)) return value;
    const key = stripQuery(normalizeHttpUrl(value));
    if (mapped.has(key)) return mapped.get(key);
    // Preserve protocol-relative form mapping when original was //host/...
    if (value.trim().startsWith("//")) {
      const alt = stripQuery(`https:${value.trim()}`);
      if (mapped.has(alt)) return mapped.get(alt);
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => rewriteValue(v, mapped));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = rewriteValue(v, mapped);
    return out;
  }
  return value;
}

async function migrateStringSet(urls) {
  const mapped = new Map();
  for (const [src, dest] of Object.entries(urlMap)) {
    if (isMigratableImageUrl(src) && isVercelBlob(dest)) mapped.set(stripQuery(src), dest);
  }
  if (rewriteOnly) return mapped;

  const list = [...urls];
  await mapPool(list, CONCURRENCY, async (url) => {
    try {
      const blob = await migrateUrl(url);
      if (blob) mapped.set(stripQuery(normalizeHttpUrl(url)), blob);
    } catch (err) {
      failed += 1;
      if (failed <= 30 || failed % 50 === 0) {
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

function rowNeedsMigration(row) {
  const set = new Set();
  collectUrls(row.property_image, set);
  collectUrls(row.images, set);
  collectUrls(row.photo_urls, set);
  collectUrls(row.vrm_images, set);
  return set.size > 0;
}

async function summary() {
  return withDb(async (client) => {
    const { rows } = await client.query(`
      SELECT
        (SELECT count(*) FROM cms.properties
          WHERE COALESCE(active,true)=true AND archived_at IS NULL)::int AS active_props,
        (SELECT count(*) FROM cms.properties
          WHERE COALESCE(active,true)=true AND archived_at IS NULL
            AND (
              (property_image ~* '^https?://' AND property_image NOT ILIKE '%blob.vercel-storage.com%')
              OR images::text ~* 'https?://(?!([^/]*blob\\.vercel-storage\\.com))'
              OR photo_urls::text ~* 'https?://(?!([^/]*blob\\.vercel-storage\\.com))'
              OR vrm_images::text ~* 'https?://(?!([^/]*blob\\.vercel-storage\\.com))'
            ))::int AS active_with_non_blob_guess
    `);
    return rows[0];
  });
}

async function main() {
  console.log(
    `Migrate property images → Blob (${dryRun ? "dry-run" : "live"}${
      activeOnly ? ", active-only" : ""
    }${rewriteOnly ? ", rewrite-only" : ""}${
      destinationNeedle ? `, destination~${destinationNeedle}` : ""
    }${
      Number.isFinite(limit) && limit > 0 ? `, limit=${limit}` : ""
    })`
  );
  console.log(`Existing map entries: ${Object.keys(urlMap).length}`);
  console.log("Before:", await summary());

  const clauses = [];
  const params = [];
  if (activeOnly) {
    clauses.push(`COALESCE(active, true) = true AND archived_at IS NULL`);
  }
  if (destinationNeedle) {
    params.push(`%${destinationNeedle}%`);
    const idx = params.length;
    clauses.push(`(
      lower(COALESCE(destination, '')) LIKE $${idx}
      OR lower(COALESCE(market, '')) LIKE $${idx}
      OR lower(COALESCE(url, '')) LIKE $${idx}
      OR lower(COALESCE(listing_url, '')) LIKE $${idx}
      OR lower(COALESCE(hundred_collection_url, '')) LIKE $${idx}
      OR lower(COALESCE(vrm_url, '')) LIKE $${idx}
      OR lower(COALESCE(name, '')) LIKE $${idx}
    )`);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : `WHERE TRUE`;

  const list = await withDb(async (client) => {
    const { rows } = await client.query(
      `
      SELECT id, name, property_image, images, photo_urls, vrm_images
      FROM cms.properties
      ${where}
      ORDER BY name NULLS LAST, id
    `,
      params
    );
    const needing = rows.filter(rowNeedsMigration);
    return Number.isFinite(limit) && limit > 0 ? needing.slice(0, limit) : needing;
  });
  console.log(`property rows with non-blob http images: ${list.length}`);

  const all = new Set();
  for (const row of list) {
    collectUrls(row.property_image, all);
    collectUrls(row.images, all);
    collectUrls(row.photo_urls, all);
    collectUrls(row.vrm_images, all);
  }
  console.log(`unique non-blob urls: ${all.size}`);

  const mapped = await migrateStringSet(all);
  console.log(`mapped: ${mapped.size}${rewriteOnly ? " (from disk map)" : ""}`);
  persistMapNow();

  if (dryRun) {
    console.log("\nDry-run done.", { uploaded, reused, failed, skippedBroken });
    return;
  }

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
      if (updated % 50 === 0) console.log(`  … updated ${updated}/${list.length} rows`);
    }
  });

  console.log("\nDone.", {
    uploaded,
    reused,
    failed,
    skippedBroken,
    rowsUpdated: updated,
    mapSize: Object.keys(urlMap).length,
  });
  console.log("After:", await summary());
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
