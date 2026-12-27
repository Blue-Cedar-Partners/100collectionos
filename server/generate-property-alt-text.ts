import { getNeonPool, json } from "./neon-db.js";
import { requireAdmin, requireSession } from "./require-session.js";
import { pickMatchingPropertyRow } from "../src/lib/propertyIdentity.js";

const VISION_PROMPT =
  "Describe this property photo concisely for accessibility alt text. Focus on what is visible: the room or outdoor space, key features, lighting, and atmosphere. Keep it under 125 characters. Do not start with 'Image of' or 'Photo of'. Return only the description.";

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => (v == null ? "" : String(v)));
}

function contextualAlt(
  index: number,
  opts: { name: string; market: string; type: string }
): string {
  const name = opts.name || "Luxury vacation rental";
  const market = opts.market;
  const type = opts.type || "property";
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

/** Template alts from contextualAlt / bulk backfill — not image-specific. */
export function isGenericAlt(alt: string | null | undefined, propertyName = "") {
  const text = String(alt || "").trim();
  if (!text) return true;
  if (/— photo \d+$/i.test(text)) return true;
  if (/\(image \d+\)$/i.test(text)) return true;
  if (/^Interior or exterior view of /i.test(text)) return true;
  if (/curated property photography \d+$/i.test(text)) return true;
  if (/^Photo \d+$/i.test(text)) return true;
  const name = String(propertyName || "").trim();
  if (name && new RegExp(`^${escapeRegExp(name)} - Photo \\d+$`, "i").test(text)) return true;
  return false;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function needsAlt(existing: string | null | undefined) {
  return !String(existing || "").trim();
}

function listingMetadataKeys(data: Record<string, any>): string[] {
  const keys = new Set<string>();
  const add = (value: unknown) => {
    const text = String(value || "").trim();
    if (!text) return;
    keys.add(text);
    keys.add(text.replace(/\/+$/, ""));
    try {
      if (/^https?:\/\//i.test(text)) {
        const pathname = new URL(text).pathname;
        if (pathname.startsWith("/destinations/")) {
          keys.add(pathname);
          keys.add(pathname.replace(/\/+$/, ""));
        }
      }
    } catch {
      /* ignore */
    }
  };
  add(data?.vrm_url);
  add(data?.listing_url);
  add(data?.url);
  add(data?.hundred_collection_url);
  return [...keys].filter(Boolean);
}

function filenameFromUrl(value: string | null | undefined): string {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const segment = new URL(raw).pathname.split("/").filter(Boolean).pop() || "";
    return decodeURIComponent(segment.split("?")[0]?.split("#")[0] || "");
  } catch {
    const segment = raw.split("/").filter(Boolean).pop() || "";
    return decodeURIComponent(segment.split("?")[0]?.split("#")[0] || "");
  }
}

/**
 * Pull existing non-template alts from image_metadata + cms.properties for a
 * property gallery, aligned to photo_urls order when possible.
 */
export async function loadExistingAltsFromTables(
  data: Record<string, any>,
  photoUrls: string[]
): Promise<string[]> {
  const out = photoUrls.map(() => "");
  if (!photoUrls.length) return out;
  const propertyName = String(data?.property_name || "").trim();
  const accept = (value: unknown) => {
    const text = String(value || "").trim();
    if (!text || isGenericAlt(text, propertyName)) return "";
    return text;
  };

  const pool = getNeonPool();
  const keys = listingMetadataKeys(data);

  // 1) cms.properties twins (may still hold custom alts after portal clears)
  try {
    const base44Id = String(data?.id || "").trim();
    const supabaseId = String(data?.supabase_property_id || "").trim();
    const listingUrl = String(data?.listing_url || data?.vrm_url || "").trim();
    const { rows: cmsRows } = await pool.query(
      `SELECT id, base44_property_id, supabase_property_id, name, property_name,
              listing_url, vrm_url, url, photo_alt_texts
       FROM cms.properties
       WHERE ($1::text <> '' AND (id = 'base44:' || $1 OR base44_property_id = $1))
          OR ($2::text <> '' AND (id = 'supabase:' || $2 OR supabase_property_id = $2))
          OR ($3::text <> '' AND (listing_url = $3 OR vrm_url = $3 OR url = $3))
       ORDER BY CASE
         WHEN id LIKE 'base44:%' THEN 0
         WHEN id LIKE 'supabase:%' THEN 1
         ELSE 2
       END`,
      [base44Id, supabaseId, listingUrl]
    );
    const incoming = {
      base44Id,
      supabaseId,
      property_name: data?.property_name || data?.name,
      listing_url: listingUrl,
      vrm_url: listingUrl,
    };
    const identityRows = cmsRows.filter(
      (row) =>
        (base44Id && (row.id === `base44:${base44Id}` || row.base44_property_id === base44Id)) ||
        (supabaseId && (row.id === `supabase:${supabaseId}` || row.supabase_property_id === supabaseId))
    );
    const urlMatch = identityRows.length ? null : pickMatchingPropertyRow(cmsRows, incoming);
    const matchedRows = identityRows.length ? identityRows : urlMatch ? [urlMatch] : [];
    for (const row of matchedRows) {
      const alts = asStringArray(row.photo_alt_texts);
      for (let i = 0; i < out.length; i++) {
        if (out[i]) continue;
        const hit = accept(alts[i]);
        if (hit) out[i] = hit;
      }
    }
  } catch (e: any) {
    console.warn("[generatePropertyAltText] cms alt lookup failed:", e?.message || e);
  }

  // 2) image_metadata by listing keys (order) + URL/filename match
  if (keys.length) {
    try {
      const { rows } = await pool.query(
        `SELECT data->>'alttext' AS alttext,
                data->>'original_url' AS original_url,
                data->>'public_url' AS public_url,
                data->>'storage_path' AS storage_path,
                data->>'filename' AS filename
         FROM supabase.image_metadata
         WHERE data->>'property_url' = ANY($1::text[])
            OR data->>'proppage' = ANY($1::text[])
         ORDER BY NULLIF(data->>'created_at', '') ASC NULLS LAST, id ASC`,
        [keys]
      );

      const byUrl = new Map<string, string>();
      const byFile = new Map<string, string>();
      const ordered: string[] = [];
      for (const row of rows) {
        const alt = accept(row.alttext);
        if (!alt) continue;
        ordered.push(alt);
        for (const candidate of [row.original_url, row.public_url, row.storage_path]) {
          const url = String(candidate || "").trim();
          if (url && !byUrl.has(url)) byUrl.set(url, alt);
        }
        for (const candidate of [row.filename, row.storage_path, filenameFromUrl(row.original_url), filenameFromUrl(row.public_url)]) {
          const file = String(candidate || "").trim();
          if (file && !byFile.has(file)) byFile.set(file, alt);
        }
      }

      for (let i = 0; i < out.length; i++) {
        if (out[i]) continue;
        const url = photoUrls[i];
        const fromUrl = accept(byUrl.get(url) || "");
        if (fromUrl) {
          out[i] = fromUrl;
          continue;
        }
        const fromFile = accept(byFile.get(filenameFromUrl(url)) || "");
        if (fromFile) {
          out[i] = fromFile;
          continue;
        }
        const fromOrder = accept(ordered[i] || "");
        if (fromOrder) out[i] = fromOrder;
      }
    } catch (e: any) {
      console.warn(
        "[generatePropertyAltText] image_metadata alt lookup failed:",
        e?.message || e
      );
    }
  }

  return out;
}

/** Write non-generic portal alts onto Neon image_metadata rows by gallery order. */
async function syncVisionAltsToImageMetadata(
  data: Record<string, any>,
  alts: string[]
) {
  const propertyName = String(data?.property_name || "").trim();
  const customAlts = alts.map((alt) => {
    const text = String(alt || "").trim();
    if (!text || isGenericAlt(text, propertyName)) return "";
    return text;
  });
  if (!customAlts.some(Boolean)) return { updated: 0 };

  const keys = listingMetadataKeys(data);
  if (!keys.length) return { updated: 0 };

  const pool = getNeonPool();
  const { rows } = await pool.query(
    `SELECT id, data->>'alttext' AS alttext
     FROM supabase.image_metadata
     WHERE data->>'property_url' = ANY($1::text[])
        OR data->>'proppage' = ANY($1::text[])
     ORDER BY NULLIF(data->>'created_at', '') ASC NULLS LAST, id ASC`,
    [keys]
  );
  if (!rows.length) return { updated: 0 };

  let updated = 0;
  for (let i = 0; i < rows.length; i++) {
    const next = customAlts[i];
    if (!next) continue;
    const current = String(rows[i]?.alttext || "").trim();
    if (current === next) continue;
    await pool.query(
      `UPDATE supabase.image_metadata
       SET data = jsonb_set(
         COALESCE(data, '{}'::jsonb),
         '{alttext}',
         to_jsonb($1::text),
         true
       )
       WHERE id = $2`,
      [next, rows[i].id]
    );
    updated += 1;
  }
  return { updated };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Gateway team limits are ~5 RPM per model — rotate to raise bulk throughput. */
const DEFAULT_VISION_MODELS = [
  "openai/gpt-4o-mini",
  "google/gemini-2.5-flash",
  "openai/gpt-4.1-mini",
  "google/gemini-2.5-flash-lite",
  "openai/gpt-4.1-nano",
];

const visionModelCooldownUntil = new Map<string, number>();
let visionModelCursor = 0;

function configuredVisionModels(usingGateway: boolean): string[] {
  const raw = String(
    process.env.AI_GATEWAY_VISION_MODELS ||
      process.env.AI_GATEWAY_VISION_MODEL ||
      process.env.OPENAI_VISION_MODEL ||
      ""
  ).trim();
  if (raw) {
    return raw
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return usingGateway ? DEFAULT_VISION_MODELS : ["gpt-4o-mini"];
}

function pickVisionModel(models: string[]): string {
  if (models.length === 1) return models[0];
  const now = Date.now();
  for (let i = 0; i < models.length; i++) {
    const idx = (visionModelCursor + i) % models.length;
    const model = models[idx];
    if ((visionModelCooldownUntil.get(model) || 0) <= now) {
      visionModelCursor = (idx + 1) % models.length;
      return model;
    }
  }
  // All cooling down — pick the soonest-ready model.
  let best = models[0];
  let bestAt = visionModelCooldownUntil.get(best) || 0;
  for (const model of models) {
    const until = visionModelCooldownUntil.get(model) || 0;
    if (until < bestAt) {
      best = model;
      bestAt = until;
    }
  }
  return best;
}

function markVisionModelRateLimited(model: string, retryAfterMs: number) {
  const wait = Math.max(1000, Math.min(120000, retryAfterMs));
  visionModelCooldownUntil.set(model, Date.now() + wait);
}

function parseRetryAfterMs(res: Response, errText: string): number {
  const header = res.headers.get("retry-after");
  if (header) {
    const asNum = Number(header);
    if (Number.isFinite(asNum) && asNum >= 0) return asNum * 1000;
  }
  const match = errText.match(/Retry after\s+(\d+)\s*s/i);
  if (match) return Number(match[1]) * 1000;
  return 15000;
}

async function visionAltViaOpenAI(imageUrl: string): Promise<string | null> {
  const gatewayKey = String(process.env.AI_GATEWAY_API_KEY || "").trim();
  const oidc = String(process.env.VERCEL_OIDC_TOKEN || "").trim();
  const key = gatewayKey || oidc || String(process.env.OPENAI_API_KEY || "").trim();
  const usingGateway = !!(gatewayKey || oidc);
  const base = String(
    process.env.AI_GATEWAY_BASE_URL ||
      (usingGateway ? "https://ai-gateway.vercel.sh/v1" : "") ||
      process.env.OPENAI_BASE_URL ||
      "https://api.openai.com/v1"
  ).replace(/\/$/, "");
  if (!key) return null;

  const models = configuredVisionModels(usingGateway);
  const maxAttempts = Math.max(6, models.length * 2);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const model = pickVisionModel(models);
    const readyAt = visionModelCooldownUntil.get(model) || 0;
    const waitForModel = readyAt - Date.now();
    if (waitForModel > 0) await sleep(waitForModel);

    try {
      const payload: Record<string, unknown> = {
        model,
        max_tokens: 80,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: VISION_PROMPT },
              { type: "image_url", image_url: { url: imageUrl, detail: "low" } },
            ],
          },
        ],
      };

      const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify(payload),
      });
      if (res.status === 429) {
        const errText = await res.text().catch(() => "");
        const waitMs = parseRetryAfterMs(res, errText);
        markVisionModelRateLimited(model, waitMs);
        console.warn(
          `[generatePropertyAltText] vision 429 ${model} (attempt ${attempt}/${maxAttempts}), cooling ${waitMs}ms`,
          errText.slice(0, 120)
        );
        continue;
      }
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        console.warn(
          "[generatePropertyAltText] vision status",
          model,
          res.status,
          errText.slice(0, 160)
        );
        // Soft-cooldown failed model briefly, then try another.
        markVisionModelRateLimited(model, 5000);
        continue;
      }
      const data = await res.json();
      const text = String(data?.choices?.[0]?.message?.content || "")
        .replace(/^["']|["']$/g, "")
        .trim();
      // Pace under ~5 RPM/model even when responses are fast.
      markVisionModelRateLimited(model, 12000);
      return text.slice(0, 200) || null;
    } catch (e: any) {
      console.warn("[generatePropertyAltText] vision failed", model, e?.message || e);
      markVisionModelRateLimited(model, 3000);
    }
  }
  return null;
}

/** Base44 Core.InvokeLLM with file_urls — works with BASE44_ACCESS_TOKEN. */
async function visionAltViaBase44(imageUrl: string): Promise<string | null> {
  const appId = String(process.env.VITE_BASE44_APP_ID || process.env.BASE44_APP_ID || "").trim();
  const token = String(process.env.BASE44_ACCESS_TOKEN || process.env.BASE44_SERVICE_TOKEN || "").trim();
  if (!appId || !token) return null;

  try {
    const res = await fetch(
      `https://base44.app/api/apps/${encodeURIComponent(appId)}/integration-endpoints/Core/InvokeLLM`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "X-App-Id": appId,
        },
        signal: AbortSignal.timeout(60000),
        body: JSON.stringify({
          prompt: VISION_PROMPT,
          file_urls: [imageUrl],
          response_json_schema: {
            type: "object",
            properties: { alt_text: { type: "string" } },
            required: ["alt_text"],
          },
        }),
      }
    );
    if (!res.ok) {
      console.warn("[generatePropertyAltText] base44 vision status", res.status);
      return null;
    }
    const data = await res.json();
    const text = String(data?.alt_text || data?.content || "")
      .replace(/^["']|["']$/g, "")
      .trim();
    return text.slice(0, 200) || null;
  } catch (e: any) {
    console.warn("[generatePropertyAltText] base44 vision failed", e?.message || e);
    return null;
  }
}

async function visionAltForUrl(imageUrl: string): Promise<string | null> {
  return (await visionAltViaOpenAI(imageUrl)) || (await visionAltViaBase44(imageUrl));
}

async function loadProperty(propertyId: string) {
  const pool = getNeonPool();
  const { rows } = await pool.query(
    `SELECT id, data FROM base44.property
     WHERE id = $1 OR data->>'id' = $1
     LIMIT 1`,
    [propertyId]
  );
  if (!rows[0]) return null;
  const data = rows[0].data && typeof rows[0].data === "object" ? rows[0].data : {};
  return { id: rows[0].id, data };
}

/**
 * Ensure photo_urls have alt text. With useVision, only writes vision (or other
 * non-template) copy — never persists contextual template placeholders.
 */
export async function ensurePropertyAltTexts(
  propertyId: string,
  opts: {
    useVision?: boolean;
    visionLimit?: number;
    /** Re-run vision even when an alt already exists (including custom). */
    force?: boolean;
    /** When using vision, also replace template/generic alts. */
    replaceGeneric?: boolean;
    /** Clear template alts to empty when vision cannot fill them. Default true with vision. */
    clearGenericOnMiss?: boolean;
  } = {}
) {
  const row = await loadProperty(propertyId);
  if (!row) return { error: "Property not found", status: 404 as const };

  const photoUrls = asStringArray(row.data.photo_urls).filter(Boolean);
  if (!photoUrls.length) {
    return {
      success: true,
      property_id: row.id,
      photo_alt_texts: [],
      generated_count: 0,
      total: 0,
      filled: 0,
    };
  }

  const existing = asStringArray(row.data.photo_alt_texts);
  const alts: string[] = photoUrls.map((_, i) => String(existing[i] || "").trim());
  const meta = {
    name: String(row.data.property_name || "Property").trim() || "Property",
    market: String(row.data.market || row.data.location_full || row.data.location_city || "").trim(),
    type: String(row.data.property_type || "home").trim().toLowerCase() || "home",
  };

  let filled = 0;
  let cleared = 0;
  let reused = 0;
  let visionUsed = 0;
  const useVision = !!opts.useVision;
  const force = !!opts.force;
  const replaceGeneric = opts.replaceGeneric !== false && useVision;
  const clearGenericOnMiss =
    opts.clearGenericOnMiss !== undefined
      ? !!opts.clearGenericOnMiss
      : useVision;
  const visionLimit = Math.max(0, Number(opts.visionLimit ?? (useVision ? 48 : 12)) || 0);

  // Prefer alts already stored in image_metadata / cms before calling vision.
  const existingFromTables = force
    ? photoUrls.map(() => "")
    : await loadExistingAltsFromTables({ ...row.data, id: row.id }, photoUrls);

  for (let i = 0; i < photoUrls.length; i++) {
    const current = alts[i];
    const currentIsGeneric = isGenericAlt(current, meta.name);
    const shouldFill =
      force ||
      needsAlt(current) ||
      (replaceGeneric && currentIsGeneric);
    if (!shouldFill) continue;

    const reusedAlt = String(existingFromTables[i] || "").trim();
    if (reusedAlt && !isGenericAlt(reusedAlt, meta.name)) {
      if (reusedAlt !== current) {
        alts[i] = reusedAlt;
        filled += 1;
        reused += 1;
      }
      continue;
    }

    let alt: string | null = null;
    if (useVision && visionUsed < visionLimit) {
      alt = await visionAltForUrl(photoUrls[i]);
      if (alt) visionUsed += 1;
    }

    if (alt) {
      if (alt === current) continue;
      alts[i] = alt;
      filled += 1;
      continue;
    }

    // Never persist template placeholders. Keep custom alts; clear templates.
    if (!needsAlt(current) && !currentIsGeneric && !force) continue;
    if (clearGenericOnMiss && currentIsGeneric) {
      alts[i] = "";
      cleared += 1;
      filled += 1;
      continue;
    }
    if (!useVision && needsAlt(current)) {
      // Non-vision gap-fill still avoided — leave empty rather than invent templates.
      continue;
    }
  }

  if (filled > 0) {
    const latest = (await loadProperty(propertyId)) || row;
    const latestUrls = asStringArray(latest.data.photo_urls).filter(Boolean);
    const altByUrl = new Map();
    photoUrls.forEach((url, i) => {
      const alt = String(alts[i] || "").trim();
      if (url && alt) altByUrl.set(url, alt);
    });
    const alignedAlts = (latestUrls.length ? latestUrls : photoUrls).map(
      (url, i) => altByUrl.get(url) || String(alts[i] || "").trim()
    );
    const pool = getNeonPool();
    await pool.query(
      `UPDATE base44.property
       SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb,
           updated_date = NOW()
       WHERE id = $1`,
      [
        row.id,
        JSON.stringify({
          photo_alt_texts: alignedAlts,
          updated_date: new Date().toISOString(),
        }),
      ]
    );
    // Alt text only. Do not resync the gallery snapshot from when vision started —
    // that would undo a removal or reorder saved while alts were generating.
    try {
      const { syncPropertyRecordToCms } = await import("./sync-property-to-cms.js");
      await syncPropertyRecordToCms(
        {
          id: row.id,
          photo_alt_texts: alignedAlts,
        },
        {
          base44Id: row.id,
          supabaseId: latest.data?.supabase_property_id || row.data?.supabase_property_id || null,
        }
      );
    } catch (e: any) {
      console.warn("[generatePropertyAltText] cms sync failed:", e?.message || e);
    }

    // Live site also reads supabase.image_metadata.alttext by gallery order.
    try {
      await syncVisionAltsToImageMetadata(latest.data, alignedAlts);
    } catch (e: any) {
      console.warn(
        "[generatePropertyAltText] image_metadata sync failed:",
        e?.message || e
      );
    }
    alts.splice(0, alts.length, ...alignedAlts);
  }

  return {
    success: true,
    property_id: row.id,
    photo_alt_texts: alts,
    generated_count: filled,
    vision_count: visionUsed,
    reused_count: reused,
    cleared_generic: cleared,
    total: photoUrls.length,
    filled,
  };
}

function propertyNeedsVisionAltPass(data: Record<string, any>): {
  needed: boolean;
  genericSlots: number;
  photoCount: number;
} {
  const urls = asStringArray(data?.photo_urls).filter(Boolean);
  const alts = asStringArray(data?.photo_alt_texts);
  const name = String(data?.property_name || "").trim();
  let genericSlots = 0;
  for (let i = 0; i < urls.length; i++) {
    if (isGenericAlt(String(alts[i] || ""), name)) genericSlots += 1;
  }
  return {
    needed: genericSlots > 0,
    genericSlots,
    photoCount: urls.length,
  };
}

/** Backfill properties that still have empty or template photo alts (vision). */
export async function ensureAllPropertyAltTexts(
  opts: {
    limit?: number;
    activeOnly?: boolean;
    useVision?: boolean;
    visionLimit?: number;
  } = {}
) {
  const pool = getNeonPool();
  const limit = Math.min(5000, Math.max(1, Number(opts.limit) || 1000));
  const activeOnly = opts.activeOnly !== false;
  const useVision = opts.useVision !== false;
  const { rows } = await pool.query(
    `SELECT id, data
     FROM base44.property
     WHERE jsonb_array_length(COALESCE(data->'photo_urls','[]'::jsonb)) > 0
       AND (
         $2::boolean = false
         OR (
           COALESCE(data->>'status','') = 'active'
           AND (data->>'archived_at' IS NULL OR data->>'archived_at' IN ('', 'null'))
         )
       )
     ORDER BY updated_date DESC NULLS LAST
     LIMIT $1`,
    [Math.min(5000, limit * 5), activeOnly]
  );

  const targets = rows
    .map((r) => ({
      id: String(r.id),
      ...propertyNeedsVisionAltPass(r.data || {}),
    }))
    .filter((r) => r.needed)
    .slice(0, limit);

  const results: Array<{
    id: string;
    filled?: number;
    vision_count?: number;
    genericSlots?: number;
    error?: string;
  }> = [];
  for (const r of targets) {
    try {
      const out = await ensurePropertyAltTexts(r.id, {
        useVision,
        replaceGeneric: true,
        clearGenericOnMiss: true,
        visionLimit: opts.visionLimit ?? (useVision ? 200 : 0),
      });
      if ("error" in out && out.error) results.push({ id: r.id, error: out.error });
      else {
        results.push({
          id: r.id,
          filled: (out as any).filled || 0,
          vision_count: (out as any).vision_count || 0,
          genericSlots: r.genericSlots,
        });
      }
    } catch (e: any) {
      results.push({ id: r.id, error: e?.message || "failed" });
    }
  }
  return {
    success: true,
    processed: results.length,
    remaining_candidates: Math.max(0, rows.filter((r) => propertyNeedsVisionAltPass(r.data || {}).needed).length - targets.length),
    results,
  };
}

export async function handleGeneratePropertyAltText(req: any, res: any, body: any = {}) {
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });

  const wantsVision = body?.use_vision === true || body?.action === "ensure_all";
  // Bulk backfill + vision upgrades are admin-only. Gap-fill (contextual alts) is
  // allowed for any signed-in user so portal property pages can auto-ensure.
  const gate = wantsVision ? await requireAdmin(req) : await requireSession(req);
  if ("error" in gate && gate.error) return json(res, gate.error, { error: gate.message });

  if (body?.action === "ensure_all") {
    const out = await ensureAllPropertyAltTexts({
      limit: body?.limit,
      useVision: body?.use_vision !== false,
      visionLimit: body?.vision_limit,
    });
    return json(res, 200, out);
  }

  const propertyId = String(body?.property_id || "").trim();
  if (!propertyId) return json(res, 400, { error: "property_id is required" });

  const useVision = body?.use_vision === true;
  const out = await ensurePropertyAltTexts(propertyId, {
    useVision,
    visionLimit: body?.vision_limit ?? (useVision ? 48 : 12),
    force: body?.force === true,
    replaceGeneric: body?.replace_generic !== false,
  });
  if ("status" in out && out.status) return json(res, out.status, { error: out.error });
  return json(res, 200, out);
}
