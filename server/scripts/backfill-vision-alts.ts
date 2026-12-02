/**
 * Replace template/generic photo_alt_texts with vision-generated copy.
 *
 * Usage:
 *   npx tsx server/scripts/backfill-vision-alts.ts
 *   npx tsx server/scripts/backfill-vision-alts.ts --limit=50
 *   npx tsx server/scripts/backfill-vision-alts.ts --active-only=false
 */
import { writeFileSync, appendFileSync, mkdirSync } from "node:fs";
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

async function listTargets(opts: { activeOnly: boolean; limit: number }) {
  const pool = getNeonPool();
  const { rows } = await pool.query(
    `SELECT id, data
     FROM base44.property
     WHERE jsonb_array_length(COALESCE(data->'photo_urls','[]'::jsonb)) > 0
       AND (
         $1::boolean = false
         OR (
           COALESCE(data->>'status','') = 'active'
           AND (data->>'archived_at' IS NULL OR data->>'archived_at' IN ('', 'null'))
         )
       )
     ORDER BY data->>'property_name' ASC`,
    [opts.activeOnly]
  );

  const targets: Array<{
    id: string;
    name: string;
    genericSlots: number;
    photoCount: number;
  }> = [];

  for (const row of rows) {
    const data = row.data || {};
    const urls = asStringArray(data.photo_urls).filter(Boolean);
    const alts = asStringArray(data.photo_alt_texts);
    const name = String(data.property_name || "").trim() || "Property";
    let genericSlots = 0;
    for (let i = 0; i < urls.length; i++) {
      if (isGenericAlt(String(alts[i] || ""), name)) genericSlots += 1;
    }
    if (!genericSlots) continue;
    targets.push({
      id: String(row.id),
      name,
      genericSlots,
      photoCount: urls.length,
    });
    if (targets.length >= opts.limit) break;
  }

  return targets;
}

async function main() {
  const activeOnly = argValue("active-only", "true") !== "false";
  const limit = Math.max(1, Number(argValue("limit", "5000")) || 5000);
  const here = dirname(fileURLToPath(import.meta.url));
  const logPath = resolve(here, "../../.tmp/vision-alt-backfill.log");
  mkdirSync(dirname(logPath), { recursive: true });

  const log = (line: string) => {
    const row = `[${new Date().toISOString()}] ${line}`;
    console.log(row);
    appendFileSync(logPath, `${row}\n`);
  };

  writeFileSync(logPath, "");
  log(`Starting vision alt backfill activeOnly=${activeOnly} limit=${limit}`);

  const targets = await listTargets({ activeOnly, limit });
  const totalGeneric = targets.reduce((n, t) => n + t.genericSlots, 0);
  log(`Queued ${targets.length} properties / ${totalGeneric} template slots`);

  let processed = 0;
  let visionTotal = 0;
  let filledTotal = 0;
  let errors = 0;

  for (const target of targets) {
    processed += 1;
    try {
      const out = await ensurePropertyAltTexts(target.id, {
        useVision: true,
        replaceGeneric: true,
        clearGenericOnMiss: false, // keep retrying templates until vision succeeds
        visionLimit: Math.max(target.photoCount, target.genericSlots),
      });
      if ("error" in out && out.error) {
        errors += 1;
        log(`ERROR ${target.name} (${target.id}): ${out.error}`);
        continue;
      }
      const vision = Number((out as any).vision_count || 0);
      const filled = Number((out as any).filled || 0);
      visionTotal += vision;
      filledTotal += filled;
      log(
        `[${processed}/${targets.length}] ${target.name}: vision=${vision} filled=${filled} wasGeneric=${target.genericSlots}`
      );
    } catch (e: any) {
      errors += 1;
      log(`ERROR ${target.name} (${target.id}): ${e?.message || e}`);
    }
  }

  log(
    `Done. processed=${processed} vision=${visionTotal} filled=${filledTotal} errors=${errors}`
  );

  // Re-count remaining generics for status.
  const remaining = await listTargets({ activeOnly, limit: 100000 });
  const remainingSlots = remaining.reduce((n, t) => n + t.genericSlots, 0);
  log(
    `Remaining properties with templates: ${remaining.length} (${remainingSlots} slots)`
  );

  await getNeonPool().end();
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
