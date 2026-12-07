import { getNeonPool, json } from "./neon-db.js";
import { requireAdmin } from "./require-session.js";

type PropertyContext = {
  property_name?: string | null;
  market?: string | null;
  destination?: string | null;
  address?: string | null;
  location_city?: string | null;
  location_state?: string | null;
  bedrooms?: string | number | null;
  bathrooms?: string | number | null;
  half_bathrooms?: string | number | null;
  sleeps?: string | number | null;
  property_type?: string | null;
  amenities?: unknown;
  unique_feature?: string | null;
  why_onehundred?: string | null;
  excerpt?: string | null;
  headline?: string | null;
  text?: string | null;
  partner_name?: string | null;
};

function trimStr(v: unknown, max = 4000) {
  const s = String(v ?? "").trim();
  return s.length > max ? s.slice(0, max) : s;
}

/** Prose only. Objects (including propdescription JSON) are not listing text. */
function textField(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "[object Object]" || trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return null;
  }
  return trimmed;
}

function amenitiesList(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .map((a) => {
        if (typeof a === "string") return a;
        if (a && typeof a === "object") {
          const o = a as Record<string, unknown>;
          return String(o.name || o.label || o.title || "").trim();
        }
        return "";
      })
      .filter(Boolean)
      .slice(0, 40)
      .join(", ");
  }
  if (typeof value === "string") return trimStr(value, 800);
  return "";
}

async function loadPropertyContext(propertyId: string): Promise<PropertyContext | null> {
  const pool = getNeonPool();
  const { rows } = await pool.query(
    `SELECT id, data FROM base44.property
     WHERE id = $1 OR data->>'id' = $1
     LIMIT 1`,
    [propertyId]
  );
  const base = rows[0]?.data && typeof rows[0].data === "object" ? rows[0].data : null;

  let sb: Record<string, unknown> | null = null;
  try {
    const sbRes = await pool.query(
      `SELECT name, destination, address, location_city, location_state,
              bedrooms, bathrooms, half_bathrooms, occupancy, house_type,
              unique_feature, why_onehundred, excerpt, headline, text,
              partner_name, propdescription
       FROM supabase.propertiesbase44
       WHERE id = $1 OR source_id = $1 OR row_id = $1
          OR ($2::text IS NOT NULL AND lower(name) = lower($2))
       LIMIT 1`,
      [propertyId, base?.property_name || null]
    );
    if (sbRes.rows[0]) sb = sbRes.rows[0];
  } catch {
    /* propertiesbase44 optional */
  }

  if (!base && !sb) return null;

  return {
    property_name: (sb?.name as string) || base?.property_name || null,
    market: base?.market || (sb?.destination as string) || null,
    destination: (sb?.destination as string) || base?.market || null,
    address: (sb?.address as string) || base?.address || null,
    location_city: (sb?.location_city as string) || base?.location_city || null,
    location_state: (sb?.location_state as string) || base?.location_state || null,
    bedrooms: sb?.bedrooms ?? base?.bedrooms ?? null,
    bathrooms: sb?.bathrooms ?? base?.bathrooms ?? null,
    half_bathrooms: sb?.half_bathrooms ?? base?.half_bathrooms ?? null,
    sleeps: sb?.occupancy ?? base?.sleeps ?? null,
    property_type: (sb?.house_type as string) || base?.property_type || null,
    amenities: base?.amenities || null,
    unique_feature: (sb?.unique_feature as string) || base?.unique_feature || null,
    why_onehundred: (sb?.why_onehundred as string) || base?.why_onehundred || null,
    excerpt: (sb?.excerpt as string) || base?.excerpt || null,
    headline: (sb?.headline as string) || base?.headline || null,
    text: textField(sb?.text) || textField(base?.text) || textField(base?.description) || null,
    partner_name: (sb?.partner_name as string) || base?.partner_name || null,
  };
}

function buildPrompt(ctx: PropertyContext, opts: {
  currentText?: string;
  previousSuggestion?: string;
  notes?: string;
}) {
  const place = [ctx.location_city, ctx.location_state, ctx.market || ctx.destination, ctx.address]
    .filter(Boolean)
    .join(" · ");
  const beds = [ctx.bedrooms != null ? `${ctx.bedrooms} bedrooms` : "", ctx.bathrooms != null ? `${ctx.bathrooms} bathrooms` : "", ctx.sleeps != null ? `sleeps ${ctx.sleeps}` : ""]
    .filter(Boolean)
    .join(", ");
  const amenities = amenitiesList(ctx.amenities);

  return `You write property descriptions for The 100 Collection — a curated portfolio of luxury vacation rentals.

Write replacement body copy for the property's "text" section. Match the house style used across the portfolio:
- Warm, informative, premium editorial voice (inviting, never salesy or clickbait)
- About 3 full paragraphs separated by blank lines (roughly 180–320 words total)
- Paragraph 1: introduce the home, setting, and standout character using only provided facts
- Paragraph 2: layout, sleeping arrangements, indoor/outdoor living, and notable amenities from the facts
- Paragraph 3: nearby area / things to do when location context exists — keep it plausible for that destination; do not invent specific businesses that are not implied by the location; close with practical stay notes only if present in the facts
- Do not invent amenities, bed counts, views, fees, or policies that are not in the facts
- Do not include a title/headline, markdown headings, bullet lists, or quotes around the whole piece
- Return ONLY the description text

Property facts:
- Name: ${trimStr(ctx.property_name) || "Unknown"}
- Partner: ${trimStr(ctx.partner_name) || "n/a"}
- Location: ${trimStr(place) || "n/a"}
- Type: ${trimStr(ctx.property_type) || "n/a"}
- Specs: ${beds || "n/a"}
- Amenities: ${amenities || "n/a"}
- Unique feature: ${trimStr(ctx.unique_feature) || "n/a"}
- Why 100 Collection: ${trimStr(ctx.why_onehundred) || "n/a"}
- Headline: ${trimStr(ctx.headline) || "n/a"}
- Excerpt: ${trimStr(ctx.excerpt) || "n/a"}
- Current text:
${trimStr(opts.currentText || ctx.text, 6000) || "(none)"}
${opts.previousSuggestion ? `\nPrevious suggestion to improve upon:\n${trimStr(opts.previousSuggestion, 6000)}\n` : ""}
${opts.notes ? `\nEditor notes for this rewrite:\n${trimStr(opts.notes, 1000)}\n` : ""}`;
}

const GATEWAY_PREFERRED_MODEL = "openai/gpt-6-astra";
/** Gateway team limits are ~5 RPM per model — rotate to raise bulk throughput. */
const GATEWAY_TEXT_MODELS = [
  GATEWAY_PREFERRED_MODEL,
  "openai/gpt-4o-mini",
  "openai/gpt-4.1-mini",
  "openai/gpt-4o",
  "google/gemini-2.5-flash",
  "anthropic/claude-sonnet-4",
];

function resolveGatewayAuth(): { key: string; base: string; models: string[] } {
  const gatewayKey = String(process.env.AI_GATEWAY_API_KEY || "").trim();
  const oidc = String(process.env.VERCEL_OIDC_TOKEN || "").trim();
  const key = gatewayKey || oidc;
  const base = String(
    process.env.AI_GATEWAY_BASE_URL || "https://ai-gateway.vercel.sh/v1"
  ).replace(/\/$/, "");
  const preferred = String(
    process.env.AI_GATEWAY_MODEL || process.env.OPENAI_TEXT_MODEL || GATEWAY_PREFERRED_MODEL
  ).trim();
  const fromEnv = String(process.env.AI_GATEWAY_TEXT_MODELS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const models = [preferred, ...fromEnv, ...GATEWAY_TEXT_MODELS].filter(
    (m, i, arr) => m && arr.indexOf(m) === i
  );
  if (!key) {
    throw new Error("AI is not configured (missing AI_GATEWAY_API_KEY)");
  }
  return { key, base, models };
}

function isRetryableModelError(status: number, errText: string): boolean {
  if (status === 429 || status === 503) return true;
  if (status === 403 || status === 402) {
    return /free tier|buy ai gateway credit|insufficient_funds|no_providers_available/i.test(
      errText
    );
  }
  return false;
}

function parseRetryAfterMs(errText: string, fallbackMs: number) {
  const m = errText.match(/retry after\s+(\d+)\s*s/i);
  if (m) return Math.min(90_000, (Number(m[1]) + 1) * 1000);
  return fallbackMs;
}

export async function generatePropertyText(
  ctx: PropertyContext,
  opts: { currentText?: string; previousSuggestion?: string; notes?: string } = {}
): Promise<string> {
  const prompt = buildPrompt(ctx, {
    currentText: opts.currentText,
    previousSuggestion: opts.previousSuggestion,
    notes: opts.notes,
  });
  return callLlm(prompt);
}

async function callLlm(prompt: string): Promise<string> {
  const { key, base, models } = resolveGatewayAuth();
  const messages = [
    {
      role: "system",
      content:
        "You are an editorial writer for The 100 Collection luxury vacation rentals. Output plain text only — about three paragraphs in the portfolio house style.",
    },
    { role: "user", content: prompt },
  ];

  let lastError = "";
  const maxRounds = models.length * 2;
  for (let attempt = 0; attempt < maxRounds; attempt++) {
    const model = models[attempt % models.length];
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(90000),
      body: JSON.stringify({
        model,
        temperature: 0.7,
        max_tokens: 1400,
        messages,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      lastError = `AI request failed (${res.status})${errText ? `: ${errText.slice(0, 200)}` : ""}`;
      if (isRetryableModelError(res.status, errText) && attempt < maxRounds - 1) {
        const waitMs = parseRetryAfterMs(errText, 2500 + attempt * 500);
        console.warn(
          `[rewritePropertyText] ${model} ${res.status}; trying next model after ${waitMs}ms`
        );
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      throw new Error(lastError);
    }

    const data = await res.json();
    const text = String(data?.choices?.[0]?.message?.content || "")
      .replace(/^```(?:text|markdown)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    if (!text) throw new Error("AI returned empty text");
    return text;
  }

  throw new Error(lastError || "AI request failed");
}

export async function handleRewritePropertyText(req: any, res: any, body: any = {}) {
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });

  const gate = await requireAdmin(req);
  if ("error" in gate && gate.error) return json(res, gate.error, { error: gate.message });

  const propertyId = String(body?.property_id || "").trim();
  const clientCtx = body?.context && typeof body.context === "object" ? (body.context as PropertyContext) : null;

  let ctx: PropertyContext | null = null;
  if (propertyId) ctx = await loadPropertyContext(propertyId);
  if (!ctx && clientCtx) ctx = clientCtx;
  if (ctx && clientCtx) ctx = { ...ctx, ...clientCtx };
  if (!ctx) return json(res, 400, { error: "property_id or context is required" });

  const currentText = trimStr(body?.current_text ?? ctx.text, 6000);
  const previousSuggestion = trimStr(body?.previous_suggestion, 6000);
  const notes = trimStr(body?.notes, 1000);

  try {
    // Suggested text only. This handler does not write propdescription, reviews,
    // amenities, or description. Callers that persist the draft must skip
    // non-empty text unless the editor explicitly replaces it.
    const text = await generatePropertyText(ctx, { currentText, previousSuggestion, notes });
    return json(res, 200, { ok: true, text });
  } catch (e: any) {
    console.error("[rewritePropertyText]", e?.message || e);
    return json(res, 500, { error: e?.message || "Failed to generate text" });
  }
}
