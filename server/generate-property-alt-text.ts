import { getNeonPool, json } from "./neon-db.js";
import { requireAdmin, requireSession } from "./require-session.js";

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

async function visionAltViaOpenAI(imageUrl: string): Promise<string | null> {
  const gatewayKey = String(process.env.AI_GATEWAY_API_KEY || "").trim();
  const oidc = String(process.env.VERCEL_OIDC_TOKEN || "").trim();
  const key = gatewayKey || oidc || String(process.env.OPENAI_API_KEY || "").trim();
  const base = String(
    process.env.AI_GATEWAY_BASE_URL ||
      (gatewayKey || oidc ? "https://ai-gateway.vercel.sh/v1" : "") ||
      process.env.OPENAI_BASE_URL ||
      "https://api.openai.com/v1"
  ).replace(/\/$/, "");
  if (!key) return null;

  const model = String(
    process.env.AI_GATEWAY_VISION_MODEL ||
      process.env.OPENAI_VISION_MODEL ||
      (gatewayKey || oidc ? "openai/gpt-4o-mini" : "gpt-4o-mini")
  ).trim();

  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(45000),
      body: JSON.stringify({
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
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      console.warn(
        "[generatePropertyAltText] openai vision status",
        res.status,
        errText.slice(0, 160)
      );
      return null;
    }
    const data = await res.json();
    const text = String(data?.choices?.[0]?.message?.content || "")
      .replace(/^["']|["']$/g, "")
      .trim();
    return text.slice(0, 200) || null;
  } catch (e: any) {
    console.warn("[generatePropertyAltText] openai vision failed", e?.message || e);
    return null;
  }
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
 * Ensure every photo_url has a non-empty alt text. Fills gaps with contextual
 * descriptions; optionally upgrades empty/generic slots via vision.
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
  let visionUsed = 0;
  const useVision = !!opts.useVision;
  const force = !!opts.force;
  const replaceGeneric = opts.replaceGeneric !== false && useVision;
  const visionLimit = Math.max(0, Number(opts.visionLimit ?? (useVision ? 48 : 12)) || 0);

  for (let i = 0; i < photoUrls.length; i++) {
    const current = alts[i];
    const shouldFill =
      force ||
      needsAlt(current) ||
      (replaceGeneric && isGenericAlt(current, meta.name));
    if (!shouldFill) continue;

    let alt: string | null = null;
    if (useVision && visionUsed < visionLimit) {
      alt = await visionAltForUrl(photoUrls[i]);
      if (alt) visionUsed += 1;
    }
    // Keep an existing custom alt if vision fails; only fall back to template when empty/generic.
    if (!alt) {
      if (!needsAlt(current) && !isGenericAlt(current, meta.name) && !force) {
        continue;
      }
      alt = contextualAlt(i, meta);
    }
    if (alt === current) continue;
    alts[i] = alt;
    filled += 1;
  }

  if (filled > 0) {
    const pool = getNeonPool();
    await pool.query(
      `UPDATE base44.property
       SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb,
           updated_date = NOW()
       WHERE id = $1`,
      [
        row.id,
        JSON.stringify({
          photo_alt_texts: alts,
          updated_date: new Date().toISOString(),
        }),
      ]
    );
    // Neon cms.properties is SoT for public galleries / alt text.
    try {
      const { syncPropertyRecordToCms } = await import("./sync-property-to-cms.js");
      await syncPropertyRecordToCms(
        {
          ...row.data,
          id: row.id,
          photo_urls: photoUrls,
          photo_alt_texts: alts,
        },
        {
          base44Id: row.id,
          supabaseId: row.data?.supabase_property_id || null,
        }
      );
    } catch (e: any) {
      console.warn("[generatePropertyAltText] cms sync failed:", e?.message || e);
    }

    // Live site also reads supabase.image_metadata.alttext by gallery order.
    try {
      await syncVisionAltsToImageMetadata(row.data, alts);
    } catch (e: any) {
      console.warn(
        "[generatePropertyAltText] image_metadata sync failed:",
        e?.message || e
      );
    }
  }

  return {
    success: true,
    property_id: row.id,
    photo_alt_texts: alts,
    generated_count: filled,
    vision_count: visionUsed,
    total: photoUrls.length,
    filled,
  };
}

/** Backfill every property that has photos but missing/short alt arrays. */
export async function ensureAllPropertyAltTexts(
  opts: { limit?: number; activeOnly?: boolean } = {}
) {
  const pool = getNeonPool();
  const limit = Math.min(5000, Math.max(1, Number(opts.limit) || 1000));
  const activeOnly = opts.activeOnly !== false;
  const { rows } = await pool.query(
    `SELECT id
     FROM base44.property
     WHERE jsonb_array_length(COALESCE(data->'photo_urls','[]'::jsonb)) > 0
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
       AND (
         $2::boolean = false
         OR (
           COALESCE(data->>'status','') = 'active'
           AND (data->>'archived_at' IS NULL OR data->>'archived_at' IN ('', 'null'))
         )
       )
     ORDER BY updated_date DESC NULLS LAST
     LIMIT $1`,
    [limit, activeOnly]
  );

  const results: Array<{ id: string; filled?: number; error?: string }> = [];
  for (const r of rows) {
    try {
      const out = await ensurePropertyAltTexts(String(r.id), { useVision: false });
      if ("error" in out && out.error) results.push({ id: r.id, error: out.error });
      else results.push({ id: r.id, filled: (out as any).filled || 0 });
    } catch (e: any) {
      results.push({ id: r.id, error: e?.message || "failed" });
    }
  }
  return {
    success: true,
    processed: results.length,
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
    const out = await ensureAllPropertyAltTexts({ limit: body?.limit });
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
