/**
 * Generate AI property body copy for active CMS rows missing text/description.
 *
 * Usage:
 *   npx tsx server/scripts/backfill-missing-property-text.ts
 *   npx tsx server/scripts/backfill-missing-property-text.ts --limit 5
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

const LIMIT = (() => {
  const idx = process.argv.indexOf("--limit");
  if (idx >= 0) return Math.max(1, Number(process.argv[idx + 1]) || 0);
  return 0;
})();

function mockRes() {
  const out: { statusCode: number; body: any } = { statusCode: 200, body: null };
  return {
    statusCode: 200,
    setHeader() {},
    end(payload: string) {
      try {
        out.body = JSON.parse(payload);
      } catch {
        out.body = payload;
      }
      out.statusCode = this.statusCode;
    },
    get result() {
      return out;
    },
  };
}

async function main() {
  const { getNeonPool } = await import("../neon-db.js");
  const { generatePropertyText } = await import("../rewrite-property-text.js");
  const { handleUpdatePropertyContent } = await import("../update-property-content.js");
  const pool = getNeonPool();

  const { rows: missing } = await pool.query(
    `SELECT id, base44_property_id, supabase_property_id,
            COALESCE(name, property_name) AS name,
            partner_name, destination, market, address,
            location_city, location_state, bedrooms, bathrooms, half_bathrooms,
            sleeps, occupancy, property_type, house_type,
            amenities, unique_feature, unique_features, why_onehundred, why_100_collection,
            excerpt, short_summary, headline, url
     FROM cms.properties
     WHERE COALESCE(active, true) = true
       AND archived_at IS NULL
       AND lower(COALESCE(status, 'active')) IN ('active', 'live')
       AND NULLIF(BTRIM(COALESCE(text, '')), '') IS NULL
       AND NULLIF(BTRIM(COALESCE(description, '')), '') IS NULL
     ORDER BY partner_name NULLS LAST, name NULLS LAST
     ${LIMIT ? `LIMIT ${LIMIT}` : ""}`
  );

  console.log(`Found ${missing.length} active properties missing text`);

  const results: Array<{
    id: string;
    name: string;
    partner_name: string | null;
    destination: string | null;
    url: string | null;
    ok: boolean;
    words?: number;
    preview?: string;
    error?: string;
  }> = [];

  for (let i = 0; i < missing.length; i++) {
    const row = missing[i];
    const label = `${i + 1}/${missing.length} ${row.name} (${row.partner_name || "n/a"})`;
    process.stdout.write(`→ ${label}… `);

    try {
      const ctx = {
        property_name: row.name,
        market: row.market || row.destination,
        destination: row.destination || row.market,
        address: row.address,
        location_city: row.location_city,
        location_state: row.location_state,
        bedrooms: row.bedrooms,
        bathrooms: row.bathrooms,
        half_bathrooms: row.half_bathrooms,
        sleeps: row.sleeps || row.occupancy,
        property_type: row.property_type || row.house_type,
        amenities: row.amenities,
        unique_feature: row.unique_feature || row.unique_features,
        why_onehundred: row.why_onehundred || row.why_100_collection,
        excerpt: row.excerpt || row.short_summary,
        headline: row.headline,
        text: null,
        partner_name: row.partner_name,
      };

      const text = await generatePropertyText(ctx, {
        notes: "Fill empty property text for an active listing. Use only provided facts.",
      });

      const base44Id =
        row.base44_property_id ||
        (String(row.id).startsWith("base44:") ? String(row.id).slice("base44:".length) : null);
      const sbId = row.supabase_property_id || null;

      const res = mockRes();
      await handleUpdatePropertyContent({ method: "POST" }, res, {
        basePropertyId: base44Id,
        supabaseRowId: sbId,
        fillMissing: true,
        fields: { description: text },
      });

      if (res.result.statusCode >= 400) {
        throw new Error(res.result.body?.error || `save failed (${res.result.statusCode})`);
      }

      // Ensure the CMS keeper row itself has text even if update matched oddly.
      await pool.query(
        `UPDATE cms.properties
         SET text = $2, description = $2, updated_at = now(), synced_at = now()
         WHERE (id = $1
            OR ($3::text IS NOT NULL AND base44_property_id = $3)
            OR ($4::text IS NOT NULL AND supabase_property_id = $4))
           AND NULLIF(BTRIM(COALESCE(text, '')), '') IS NULL
           AND NULLIF(BTRIM(COALESCE(description, '')), '') IS NULL`,
        [row.id, text, base44Id, sbId]
      );

      const words = text.trim().split(/\s+/).filter(Boolean).length;
      console.log(`ok (${words} words)`);
      results.push({
        id: row.id,
        name: row.name,
        partner_name: row.partner_name,
        destination: row.destination || row.market,
        url: row.url,
        ok: true,
        words,
        preview: text.slice(0, 180).replace(/\s+/g, " "),
      });
    } catch (err: any) {
      console.log(`FAIL ${err?.message || err}`);
      results.push({
        id: row.id,
        name: row.name,
        partner_name: row.partner_name,
        destination: row.destination || row.market,
        url: row.url,
        ok: false,
        error: err?.message || String(err),
      });
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }

    // Stay under ~5 RPM per model while rotating models inside generatePropertyText.
    await new Promise((r) => setTimeout(r, 2500));
  }

  const outDir = resolve(ROOT, ".tmp");
  mkdirSync(outDir, { recursive: true });
  const outPath = resolve(outDir, "backfill-missing-property-text.json");
  const summary = {
    total: results.length,
    ok: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  };
  writeFileSync(outPath, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ ...summary, results: undefined, outPath }, null, 2));
  process.exit(summary.failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
