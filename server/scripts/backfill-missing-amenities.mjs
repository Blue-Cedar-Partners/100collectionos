#!/usr/bin/env node
/**
 * Backfill empty amenities[] for live cms.properties rows.
 * Sources (in order, merged): propdescription lists → VRM scrape → text heuristics → LLM.
 *
 * Usage:
 *   node server/scripts/backfill-missing-amenities.mjs
 *   node server/scripts/backfill-missing-amenities.mjs --limit=50 --dry-run
 *   node server/scripts/backfill-missing-amenities.mjs --no-scrape --no-llm
 */
import fs from "fs";
import path from "path";
import pg from "pg";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "../..");

function loadEnv() {
  for (const file of [".env.local", ".env"]) {
    const p = path.join(root, file);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, "utf8").split("\n")) {
      if (!line || line.startsWith("#") || !line.includes("=")) continue;
      const i = line.indexOf("=");
      const k = line.slice(0, i).trim();
      const v = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
      if (!(k in process.env)) process.env[k] = v;
    }
  }
}
loadEnv();

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? "true"] : [a, "true"];
  })
);
const LIMIT = args.limit ? Number(args.limit) : null;
const OFFSET = Number(args.offset || 0);
const DRY = args["dry-run"] === "true";
const DO_SCRAPE = args["no-scrape"] !== "true";
const DO_LLM = args["no-llm"] !== "true";
const SCRAPE_CONCURRENCY = Math.min(Number(args["scrape-concurrency"] || 8), 16);
const LLM_CONCURRENCY = Math.min(Number(args["llm-concurrency"] || 6), 12);
const MIN_OK = Number(args["min-ok"] || 4);

const FILTERED_KEYS = [
  "pet_friendly",
  "private_pool",
  "heated_pool",
  "private_hot_tub",
  "ocean_view",
  "mountain_view",
  "beach_access",
  "waterfront",
  "fire_pit",
  "fireplace",
  "outdoor_space",
  "game_room",
  "home_theater",
  "chefs_kitchen",
  "gym",
  "elevator",
  "pickleball_tennis",
  "ski_in_out",
  "workspace_wifi",
  "parking",
  "ev_charging",
];

/** phrase / regex → amenity label (conservative; only when clearly present) */
const HEURISTICS = [
  [/\bair\s*conditioning\b|\bcentral\s+a\/?c\b|\ba\/c\b/i, "Air conditioning"],
  [/\bheat(?:ing|ed)\b|\bcentral\s+heat/i, "Heating"],
  [/\bwifi\b|\bwi-?fi\b|\bwireless\s+internet\b|\binternet\b/i, "Wireless Internet"],
  [/\bfull(?:y)?\s+equipped\s+kitchen\b|\bchef'?s?\s+kitchen\b|\bkitchen\b/i, "Kitchen"],
  [/\brefrigerator\b|\bfridge\b/i, "Refrigerator"],
  [/\bdishwasher\b/i, "Dishwasher"],
  [/\bmicrowave\b/i, "Microwave"],
  [/\boven\b/i, "Oven"],
  [/\bstove\b|\bcooktop\b/i, "Stove"],
  [/\bcoffee\s*maker\b|\bespresso\b/i, "Coffee maker"],
  [/\bblender\b/i, "Blender"],
  [/\bcookware\b|\bpots?\s+and\s+pans\b/i, "Cookware"],
  [/\bdishes\b|\bsilverware\b/i, "Dishes and silverware"],
  [/\bwasher\b|\bin-?home\s+laundry\b|\blaundry\b/i, "Washer"],
  [/\bdryer\b/i, "Dryer"],
  [/\blinens?\b/i, "Linens Included"],
  [/\btowels?\b/i, "Towels provided"],
  [/\bhot\s*tub\b|\bjacuzzi\b/i, "Hot Tub"],
  [/\bprivate\s+pool\b|\bswimming\s+pool\b|(?<!community\s)\bpool\b/i, "Private Pool"],
  [/\bheated\s+pool\b/i, "Heated Pool"],
  [/\bfire\s*pit\b|\bfirepit\b/i, "Fire Pit"],
  [/\bfireplace\b|\bwood[- ]burning\b/i, "Fireplace"],
  [/\bbbq\b|\bgrill\b|\bbarbecue\b/i, "BBQ grill"],
  [/\bpatio\b|\bbalcony\b|\bdeck\b/i, "Patio or balcony"],
  [/\bgarden\b|\bbackyard\b|\byard\b/i, "Garden or backyard"],
  [/\boutdoor\s+dining\b|\boutdoor\s+space\b/i, "Outdoor Dining"],
  [/\bocean\s+views?\b|\boceanfront\b/i, "Ocean View"],
  [/\bmountain\s+views?\b/i, "Mountain View"],
  [/\bbeach\s+access\b|\bbeachfront\b|\bprivate\s+beach\b/i, "Private Beach"],
  [/\bwaterfront\b|\bdock\b|\blakefront\b|\briverfront\b/i, "Waterfront"],
  [/\bgame\s+room\b|\bbilliards?\b|\bping\s*pong\b/i, "Game Room"],
  [/\bhome\s+theater\b|\bmedia\s+room\b|\btheatre\b/i, "Home Theater"],
  [/\bgym\b|\bfitness\s+(?:room|center)\b/i, "Gym"],
  [/\belevator\b/i, "Elevator"],
  [/\btennis\b|\bpickleball\b/i, "Tennis Court"],
  [/\bev\s+charg/i, "EV Charger"],
  [/\bpet[- ]?friendly\b|\bpets?\s+allowed\b|\bpets?\s+welcome\b/i, "Pet Friendly"],
  [/\bparking\b|\bgarage\b/i, "Parking"],
  [/\bsmart\s+tv\b|\btelevision\b|(?<![a-z])tvs?(?![a-z])/i, "TV"],
  [/\bsauna\b/i, "Sauna"],
  [/\bconcierge\b/i, "Concierge"],
  [/\bworkspace\b|\blaptop[- ]friendly\b/i, "Laptop friendly workspace"],
  [/\bsmoke\s+detector\b/i, "Smoke detector"],
  [/\bcarbon\s+monoxide\b/i, "Carbon monoxide detector"],
  [/\bfire\s+extinguisher\b/i, "Fire extinguisher"],
];

function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list || []) {
    const a = String(raw || "")
      .replace(/&amp;/g, "&")
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, " ")
      .trim();
    if (!a || a.length > 60) continue;
    const key = a.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}

function fromPropDescription(pd) {
  if (!pd || typeof pd !== "object") return [];
  const lists = [
    pd.generalAmenities,
    pd.indoorLiving,
    pd.outdoorLiving,
    pd.kitchenDining,
    pd.amenities,
  ];
  const out = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const a of list) out.push(a);
  }
  return dedupe(out);
}

function fromHeuristics(text) {
  const corpus = String(text || "");
  if (corpus.length < 40) return [];
  const out = [];
  for (const [re, label] of HEURISTICS) {
    if (re.test(corpus)) out.push(label);
  }
  return dedupe(out);
}

function extractFromHtml(html) {
  if (!html) return [];
  const out = [];
  const patterns = [
    /class="pdp-amenities-item-text">([^<]+)</gi,
    /itemprop="amenityFeature"[^>]*>\s*<[^>]+>\s*([^<]+)/gi,
    /"amenityFeature"\s*:\s*\[([^\]]+)\]/gi,
    /data-amenity[^>]*>\s*([^<]{2,40})</gi,
    /class="[^"]*amenit[^"]*item[^"]*"[^>]*>\s*(?:<[^>]+>)*\s*([^<]{2,40})</gi,
  ];
  for (const re of patterns) {
    for (const m of html.matchAll(re)) {
      if (re.source.includes("amenityFeature") && m[1]?.includes("{")) {
        try {
          const arr = JSON.parse(`[${m[1]}]`);
          for (const item of arr) {
            const name = item?.name || item?.value || item;
            if (typeof name === "string") out.push(name);
          }
        } catch {
          /* ignore */
        }
      } else if (m[1]) {
        out.push(m[1]);
      }
    }
  }
  // JSON-LD amenityFeature blocks
  for (const m of html.matchAll(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  )) {
    try {
      const data = JSON.parse(m[1]);
      const nodes = Array.isArray(data) ? data : [data];
      for (const node of nodes) {
        const feats = node?.amenityFeature || node?.containsPlace?.amenityFeature;
        if (!Array.isArray(feats)) continue;
        for (const f of feats) {
          const name = typeof f === "string" ? f : f?.name;
          if (name) out.push(name);
        }
      }
    } catch {
      /* ignore */
    }
  }
  return dedupe(out).filter(
    (a) =>
      !/show all|show less|amenities|learn more|book now/i.test(a) &&
      a.split(" ").length <= 8
  );
}

async function scrapeAmenities(url) {
  if (!url || !/^https?:\/\//i.test(url)) return [];
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(14000),
    });
    if (!res.ok) return [];
    const html = await res.text();
    if (/just a moment|cf-browser-verification|access denied|403 forbidden/i.test(html.slice(0, 4000))) {
      return [];
    }
    return extractFromHtml(html);
  } catch {
    return [];
  }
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
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

async function llmAmenities(row, seed) {
  const key = String(process.env.AI_GATEWAY_API_KEY || process.env.OPENAI_API_KEY || "").trim();
  if (!key) return [];
  const base = String(
    process.env.AI_GATEWAY_BASE_URL ||
      process.env.OPENAI_BASE_URL ||
      "https://ai-gateway.vercel.sh/v1"
  ).replace(/\/$/, "");
  const model =
    process.env.OPENAI_TEXT_MODEL ||
    process.env.AI_GATEWAY_MODEL ||
    "openai/gpt-4o-mini";

  const copy = [row.excerpt, row.description || row.text, row.unique_features || row.unique_feature]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 3500);

  const prompt = `Extract guest amenities for this vacation rental. Only include amenities clearly supported by the text. Do not invent.

Return JSON: {"amenities":["Air conditioning","Wireless Internet",...]}
Use short Airbnb-style labels (e.g. "Kitchen", "Washer", "Dryer", "Fire Pit", "BBQ grill", "Patio or balcony", "Hot Tub", "Pet Friendly").
Prefer 8–25 items when the text supports them. Omit unknowns.

Property: ${row.name || ""}
Destination: ${row.destination || ""}
Already known: ${(seed || []).join(", ") || "(none)"}
Text:
${copy}`;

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
        temperature: 0,
        max_tokens: 500,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "You extract vacation rental amenities from listing copy. Never invent. Reply with JSON only.",
          },
          { role: "user", content: prompt },
        ],
      }),
    });
    if (!res.ok) {
      const err = await res.text().catch(() => "");
      if (process.env.DEBUG_AMENITY_LLM) console.warn("llm fail", res.status, err.slice(0, 200));
      return [];
    }
    const data = await res.json();
    const raw = String(data?.choices?.[0]?.message?.content || "").trim();
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed?.amenities) ? parsed.amenities : Array.isArray(parsed) ? parsed : [];
    return dedupe(list);
  } catch {
    return [];
  }
}

function inferFiltered(corpus, amenities, existing = []) {
  const text = [corpus, ...(amenities || [])].join("\n");
  const keys = new Set(existing.filter((k) => FILTERED_KEYS.includes(k)));
  const rules = [
    ["pet_friendly", /\bpet[- ]?friendly\b|\bpets?\s+allowed\b|\bpets?\s+welcome\b/i, /\bno\s+pets?\b/i],
    ["private_pool", /\bprivate\s+pool\b|\bswimming\s+pool\b|(?<!community\s)\bpools?\b/i, /\bno\s+pool\b/i],
    ["heated_pool", /\bheated\s+pool\b/i],
    ["private_hot_tub", /\bhot\s*tub\b|\bjacuzzi\b/i],
    ["ocean_view", /\bocean\s+views?\b|\boceanfront\b/i],
    ["mountain_view", /\bmountain\s+views?\b/i],
    ["beach_access", /\bbeach\s+access\b|\bbeachfront\b|\bprivate\s+beach\b/i],
    ["waterfront", /\bwaterfront\b|\bdock\b|\blakefront\b|\briverfront\b/i],
    ["fire_pit", /\bfire\s*pit\b|\bfirepit\b/i],
    ["fireplace", /\bfireplace\b/i],
    ["outdoor_space", /\bpatio\b|\bdeck\b|\bbalcony\b|\bgrill\b|\bfire\s*pit\b|\boutdoor\b/i],
    ["game_room", /\bgame\s+room\b/i],
    ["home_theater", /\bhome\s+theater\b|\bmedia\s+room\b/i],
    ["chefs_kitchen", /\bchef'?s?\s+kitchen\b|\bgourmet\s+kitchen\b/i],
    ["gym", /\bgym\b|\bfitness\b/i],
    ["elevator", /\belevator\b/i],
    ["pickleball_tennis", /\btennis\b|\bpickleball\b/i],
    ["ski_in_out", /\bski[- ]?in\b|\bski[- ]?out\b/i],
    ["workspace_wifi", /\bwifi\b|\bwi-?fi\b|\bwireless\s+internet\b|\bworkspace\b/i],
    ["parking", /\bparking\b|\bgarage\b/i],
    ["ev_charging", /\bev\s+charg/i],
  ];
  for (const [key, pos, neg] of rules) {
    if (neg && neg.test(text)) continue;
    if (pos.test(text)) keys.add(key);
  }
  if (keys.has("heated_pool")) keys.add("private_pool");
  return FILTERED_KEYS.filter((k) => keys.has(k));
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL || process.env.NEON_DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 8,
});

const { rows } = await pool.query(
  `
  SELECT id, base44_property_id, supabase_property_id, name, partner_name, destination,
         description, text, excerpt, unique_feature, unique_features,
         vrm_url, listing_url, propdescription, filtered_amenities, pet_friendly
  FROM cms.properties
  WHERE COALESCE(active, true) = true
    AND lower(COALESCE(status, 'active')) IN ('active', 'live', 'approved')
    AND archived_at IS NULL
    AND (
      amenities IS NULL
      OR amenities = 'null'::jsonb
      OR amenities = '[]'::jsonb
      OR (jsonb_typeof(amenities) = 'array' AND jsonb_array_length(amenities) = 0)
    )
  ORDER BY partner_name NULLS LAST, name
  OFFSET $1
  LIMIT $2
`,
  [OFFSET, LIMIT || 100000]
);

console.log(`Loaded ${rows.length} properties missing amenities (offset=${OFFSET}, dry=${DRY}, scrape=${DO_SCRAPE}, llm=${DO_LLM})`);

// Phase 1: propdesc + heuristics
for (const row of rows) {
  const pd = fromPropDescription(row.propdescription);
  const heur = fromHeuristics(
    [row.excerpt, row.description, row.text, row.unique_feature, row.unique_features].filter(Boolean).join("\n")
  );
  row._amenities = dedupe([...pd, ...heur]);
  row._sources = {
    propdesc: pd.length,
    heuristic: heur.length,
    scrape: 0,
    llm: 0,
  };
}

// Phase 2: scrape
if (DO_SCRAPE) {
  console.log(`Scraping up to ${rows.length} listing URLs (concurrency ${SCRAPE_CONCURRENCY})...`);
  let scrapedOk = 0;
  await mapPool(rows, SCRAPE_CONCURRENCY, async (row, idx) => {
    const url = row.vrm_url || row.listing_url;
    const scraped = await scrapeAmenities(url);
    if (scraped.length) {
      row._amenities = dedupe([...row._amenities, ...scraped]);
      row._sources.scrape = scraped.length;
      scrapedOk += 1;
    }
    if ((idx + 1) % 50 === 0 || idx + 1 === rows.length) {
      console.log(`  scrape progress ${idx + 1}/${rows.length} (hits=${scrapedOk})`);
    }
  });
  console.log(`Scrape done. Hits with amenities: ${scrapedOk}`);
}

// Phase 3: LLM for thin results
if (DO_LLM) {
  // Enrich when scrape found nothing or the merged list is still thin.
  const needLlm = rows.filter(
    (r) => (r._sources?.scrape || 0) === 0 || (r._amenities?.length || 0) < MIN_OK
  );
  console.log(
    `LLM enrich for ${needLlm.length} properties (no scrape or <${MIN_OK} amenities; concurrency ${LLM_CONCURRENCY})...`
  );
  let llmOk = 0;
  await mapPool(needLlm, LLM_CONCURRENCY, async (row, idx) => {
    const list = await llmAmenities(row, row._amenities);
    if (list.length) {
      row._amenities = dedupe([...row._amenities, ...list]);
      row._sources.llm = list.length;
      llmOk += 1;
    }
    if ((idx + 1) % 25 === 0 || idx + 1 === needLlm.length) {
      console.log(`  llm progress ${idx + 1}/${needLlm.length} (hits=${llmOk})`);
    }
  });
  console.log(`LLM done. Hits: ${llmOk}`);
}

// Phase 4: persist
let updated = 0;
let skipped = 0;
const summary = [];

for (const row of rows) {
  const amenities = dedupe(row._amenities || []);
  if (amenities.length < 1) {
    skipped += 1;
    summary.push({ name: row.name, n: 0, skipped: true, sources: row._sources });
    continue;
  }

  const existingFa = Array.isArray(row.filtered_amenities) ? row.filtered_amenities : [];
  const filtered = inferFiltered(
    [row.excerpt, row.description, row.text, amenities.join(" | ")].join("\n"),
    amenities,
    existingFa
  );

  if (DRY) {
    updated += 1;
    summary.push({ name: row.name, n: amenities.length, sources: row._sources, filtered });
    continue;
  }

  await pool.query(
    `
    UPDATE cms.properties
    SET amenities = $1::jsonb,
        categories = $1::jsonb,
        prop_categories = $1::jsonb,
        filtered_amenities = $2::jsonb,
        propdescription = COALESCE(propdescription, '{}'::jsonb)
          || jsonb_build_object('generalAmenities', $1::jsonb),
        pet_friendly = CASE WHEN $2::jsonb ? 'pet_friendly' THEN 'true' ELSE pet_friendly END,
        updated_at = NOW(),
        synced_at = NOW()
    WHERE id = $3
  `,
    [JSON.stringify(amenities), JSON.stringify(filtered), row.id]
  );

  const b44Id = String(row.base44_property_id || row.id || "").replace(/^base44:/, "");
  if (b44Id) {
    await pool.query(
      `
      UPDATE base44.property
      SET data = jsonb_set(
        COALESCE(data, '{}'::jsonb)
          || jsonb_build_object(
            'amenities', $1::jsonb,
            'filtered_amenities', $2::jsonb,
            'categories', $1::jsonb,
            'prop_categories', $1::jsonb
          )
          || CASE WHEN $2::jsonb ? 'pet_friendly'
              THEN jsonb_build_object('pet_friendly', true) ELSE '{}'::jsonb END,
        '{propdescription}',
        COALESCE(data->'propdescription', '{}'::jsonb)
          || jsonb_build_object('generalAmenities', $1::jsonb)
      ),
      updated_date = NOW()
      WHERE id = $3
    `,
      [JSON.stringify(amenities), JSON.stringify(filtered), b44Id]
    );
  }

  if (row.supabase_property_id || row.name) {
    await pool.query(
      `
      UPDATE supabase.propertiesbase44
      SET categories = $1::jsonb,
          prop_categories = $1::jsonb,
          filtered_amenities = $2::jsonb
      WHERE ($3::text IS NOT NULL AND id::text = $3)
         OR name = $4
    `,
      [
        JSON.stringify(amenities),
        JSON.stringify(filtered),
        row.supabase_property_id ? String(row.supabase_property_id) : null,
        row.name,
      ]
    );
  }

  updated += 1;
  summary.push({ name: row.name, n: amenities.length, sources: row._sources, filtered: filtered.length });
  if (updated % 50 === 0) console.log(`  saved ${updated}/${rows.length}`);
}

const stillMissing = await pool.query(`
  SELECT COUNT(*)::int AS n
  FROM cms.properties
  WHERE COALESCE(active, true) = true
    AND lower(COALESCE(status, 'active')) IN ('active', 'live', 'approved')
    AND archived_at IS NULL
    AND (
      amenities IS NULL OR amenities = 'null'::jsonb OR amenities = '[]'::jsonb
      OR (jsonb_typeof(amenities) = 'array' AND jsonb_array_length(amenities) = 0)
    )
`);

console.log("\n=== DONE ===");
console.log(`updated=${updated} skipped=${skipped} dry=${DRY}`);
console.log(`remaining missing amenities (live): ${stillMissing.rows[0].n}`);

const withCounts = summary.filter((s) => !s.skipped).sort((a, b) => a.n - b.n);
console.log("smallest fills:", withCounts.slice(0, 10));
console.log("largest fills:", withCounts.slice(-10).reverse());

await pool.end();
