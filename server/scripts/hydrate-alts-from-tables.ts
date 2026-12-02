/**
 * Copy existing non-template alts from image_metadata / cms.properties into
 * base44.property.photo_alt_texts (no vision calls).
 *
 * Usage:
 *   npx tsx server/scripts/hydrate-alts-from-tables.ts
 *   npx tsx server/scripts/hydrate-alts-from-tables.ts --limit=200
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getNeonPool } from "../neon-db.js";
import {
  ensurePropertyAltTexts,
  isGenericAlt,
} from "../generate-property-alt-text.js";

function argValue(name: string, fallback?: string) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  return hit.slice(name.length + 3);
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => (v == null ? "" : String(v)));
}

async function main() {
  const limit = Math.max(1, Number(argValue("limit", "5000")) || 5000);
  const here = dirname(fileURLToPath(import.meta.url));
  const logPath = resolve(here, "../../.tmp/hydrate-alts-from-tables.log");
  mkdirSync(dirname(logPath), { recursive: true });
  writeFileSync(logPath, "");
  const log = (line: string) => {
    const row = `[${new Date().toISOString()}] ${line}`;
    console.log(row);
    appendFileSync(logPath, `${row}\n`);
  };

  const pool = getNeonPool();
  const { rows } = await pool.query(
    `SELECT id, data
     FROM base44.property
     WHERE jsonb_array_length(COALESCE(data->'photo_urls','[]'::jsonb)) > 0
     ORDER BY data->>'property_name' ASC`
  );

  const targets = rows
    .map((row) => {
      const data = row.data || {};
      const urls = asStringArray(data.photo_urls).filter(Boolean);
      const alts = asStringArray(data.photo_alt_texts);
      const name = String(data.property_name || "").trim();
      let missing = 0;
      for (let i = 0; i < urls.length; i++) {
        if (isGenericAlt(String(alts[i] || ""), name)) missing += 1;
      }
      return {
        id: String(row.id),
        name: name || "Property",
        missing,
      };
    })
    .filter((row) => row.missing > 0)
    .slice(0, limit);

  log(`Hydrating ${targets.length} properties from existing table alts`);

  let reusedTotal = 0;
  let filledTotal = 0;
  let errors = 0;

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    try {
      const out = await ensurePropertyAltTexts(target.id, {
        useVision: false,
        replaceGeneric: true,
        clearGenericOnMiss: false,
        visionLimit: 0,
      });
      if ("error" in out && out.error) {
        errors += 1;
        log(`ERROR ${target.name}: ${out.error}`);
        continue;
      }
      const reused = Number((out as any).reused_count || 0);
      const filled = Number((out as any).filled || 0);
      reusedTotal += reused;
      filledTotal += filled;
      if (reused || filled) {
        log(
          `[${i + 1}/${targets.length}] ${target.name}: reused=${reused} filled=${filled} missingWas=${target.missing}`
        );
      }
    } catch (e: any) {
      errors += 1;
      log(`ERROR ${target.name}: ${e?.message || e}`);
    }
  }

  log(`Done. reused=${reusedTotal} filled=${filledTotal} errors=${errors}`);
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
