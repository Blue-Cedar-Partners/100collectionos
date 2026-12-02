/**
 * Fill empty/template photo_alt_texts with existing table alts first, then vision.
 * Loops until no active properties still have missing alts (or max-passes reached).
 *
 * Usage:
 *   npx tsx server/scripts/backfill-vision-alts.ts
 *   npx tsx server/scripts/backfill-vision-alts.ts --limit=50
 *   npx tsx server/scripts/backfill-vision-alts.ts --active-only=false
 *   npx tsx server/scripts/backfill-vision-alts.ts --max-passes=20
 */
import { appendFileSync, mkdirSync } from "node:fs";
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
  }

  // Smallest gaps first so progress lands quickly, then resume larger galleries.
  targets.sort((a, b) => a.genericSlots - b.genericSlots || a.name.localeCompare(b.name));
  return targets.slice(0, opts.limit);
}

async function main() {
  const activeOnly = argValue("active-only", "true") !== "false";
  const limit = Math.max(1, Number(argValue("limit", "5000")) || 5000);
  const maxPasses = Math.max(1, Number(argValue("max-passes", "50")) || 50);
  const here = dirname(fileURLToPath(import.meta.url));
  const logPath = resolve(here, "../../.tmp/vision-alt-backfill.log");
  mkdirSync(dirname(logPath), { recursive: true });

  const log = (line: string) => {
    const row = `[${new Date().toISOString()}] ${line}`;
    console.log(row);
    appendFileSync(logPath, `${row}\n`);
  };

  log(`Starting vision alt backfill activeOnly=${activeOnly} limit=${limit} maxPasses=${maxPasses}`);

  let grandVision = 0;
  let grandFilled = 0;
  let grandReused = 0;
  let grandErrors = 0;

  for (let pass = 1; pass <= maxPasses; pass++) {
    const targets = await listTargets({ activeOnly, limit });
    const totalGeneric = targets.reduce((n, t) => n + t.genericSlots, 0);
    log(`Pass ${pass}: queued ${targets.length} properties / ${totalGeneric} missing slots`);
    if (!targets.length) {
      log("All active property image alts are filled.");
      break;
    }

    let processed = 0;
    for (const target of targets) {
      processed += 1;
      log(
        `Pass ${pass} [${processed}/${targets.length}] start ${target.name} missing=${target.genericSlots}`
      );
      try {
        const out = await ensurePropertyAltTexts(target.id, {
          useVision: true,
          replaceGeneric: true,
          clearGenericOnMiss: false,
          visionLimit: Math.max(target.photoCount, target.genericSlots),
        });
        if ("error" in out && out.error) {
          grandErrors += 1;
          log(`ERROR ${target.name} (${target.id}): ${out.error}`);
          continue;
        }
        const vision = Number((out as any).vision_count || 0);
        const filled = Number((out as any).filled || 0);
        const reused = Number((out as any).reused_count || 0);
        grandVision += vision;
        grandFilled += filled;
        grandReused += reused;
        log(
          `Pass ${pass} [${processed}/${targets.length}] ${target.name}: vision=${vision} reused=${reused} filled=${filled}`
        );
      } catch (e: any) {
        grandErrors += 1;
        log(`ERROR ${target.name} (${target.id}): ${e?.message || e}`);
      }
    }

    const remaining = await listTargets({ activeOnly, limit: 100000 });
    const remainingSlots = remaining.reduce((n, t) => n + t.genericSlots, 0);
    log(
      `Pass ${pass} complete. remainingProps=${remaining.length} remainingSlots=${remainingSlots} totals filled=${grandFilled} vision=${grandVision} reused=${grandReused} errors=${grandErrors}`
    );
    if (!remaining.length) break;
  }

  log(
    `Done. filled=${grandFilled} vision=${grandVision} reused=${grandReused} errors=${grandErrors}`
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
