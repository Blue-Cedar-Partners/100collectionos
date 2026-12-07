import { getNeonPool, json } from "./neon-db.js";
import { requireAdmin, requireSession } from "./require-session.js";

export const DEFAULT_AMENITY_ICONS: Array<{ match_text: string; icon_key: string }> = [
  { match_text: "wifi", icon_key: "Wifi" },
  { match_text: "internet", icon_key: "Wifi" },
  { match_text: "wireless internet", icon_key: "Wifi" },
  { match_text: "television", icon_key: "Tv" },
  { match_text: "smart tv", icon_key: "Tv" },
  { match_text: "tv", icon_key: "Tv" },
  { match_text: "air conditioning", icon_key: "Wind" },
  { match_text: "heating", icon_key: "Wind" },
  { match_text: "coffee", icon_key: "Coffee" },
  { match_text: "washer", icon_key: "Droplets" },
  { match_text: "dryer", icon_key: "Droplets" },
  { match_text: "laundry", icon_key: "Droplets" },
  { match_text: "swimming", icon_key: "Waves" },
  { match_text: "pool", icon_key: "Waves" },
  { match_text: "hot tub", icon_key: "Flame" },
  { match_text: "fireplace", icon_key: "Flame" },
  { match_text: "fire pit", icon_key: "Flame" },
  { match_text: "fire", icon_key: "Flame" },
  { match_text: "game room", icon_key: "Gamepad2" },
  { match_text: "game", icon_key: "Gamepad2" },
  { match_text: "entertainment", icon_key: "Gamepad2" },
  { match_text: "parking", icon_key: "Car" },
  { match_text: "garage", icon_key: "Car" },
  { match_text: "security", icon_key: "Shield" },
  { match_text: "safe", icon_key: "Shield" },
  { match_text: "key", icon_key: "Key" },
  { match_text: "lock", icon_key: "Key" },
  { match_text: "phone", icon_key: "Phone" },
  { match_text: "camera", icon_key: "Camera" },
  { match_text: "music", icon_key: "Music" },
  { match_text: "sound", icon_key: "Music" },
  { match_text: "patio", icon_key: "Sun" },
  { match_text: "deck", icon_key: "Sun" },
  { match_text: "outdoor", icon_key: "Sun" },
  { match_text: "balcony", icon_key: "Home" },
  { match_text: "kitchen", icon_key: "UtensilsCrossed" },
  { match_text: "chef", icon_key: "ChefHat" },
  { match_text: "grill", icon_key: "Flame" },
  { match_text: "bbq", icon_key: "Flame" },
  { match_text: "pet", icon_key: "PawPrint" },
  { match_text: "mountain", icon_key: "Mountain" },
  { match_text: "ocean", icon_key: "Waves" },
  { match_text: "beach", icon_key: "Palmtree" },
  { match_text: "ev", icon_key: "Zap" },
  { match_text: "electric", icon_key: "Zap" },
  { match_text: "workspace", icon_key: "Monitor" },
  { match_text: "elevator", icon_key: "Building2" },
  { match_text: "gym", icon_key: "Dumbbell" },
  { match_text: "sauna", icon_key: "Flame" },
  { match_text: "default", icon_key: "Check" },
];

export const ALLOWED_AMENITY_ICON_KEYS = [
  "Wifi",
  "Bluetooth",
  "Rss",
  "Monitor",
  "Laptop",
  "Printer",
  "Smartphone",
  "Phone",
  "Tablet",
  "Tv",
  "Clapperboard",
  "Film",
  "Projector",
  "Speaker",
  "Headphones",
  "Music",
  "Radio",
  "Gamepad2",
  "Joystick",
  "Dice5",
  "Puzzle",
  "BookOpen",
  "Library",
  "Newspaper",
  "Wind",
  "Fan",
  "Snowflake",
  "Thermometer",
  "ThermometerSun",
  "Flame",
  "Heater",
  "Zap",
  "Plug",
  "BatteryCharging",
  "Droplets",
  "ShowerHead",
  "Bath",
  "Coffee",
  "CupSoda",
  "Wine",
  "Beer",
  "Martini",
  "Utensils",
  "UtensilsCrossed",
  "ChefHat",
  "CookingPot",
  "Soup",
  "Salad",
  "Pizza",
  "Sandwich",
  "IceCreamCone",
  "Refrigerator",
  "Microwave",
  "Blend",
  "Anvil",
  "Sun",
  "Moon",
  "Sunset",
  "CloudSun",
  "Umbrella",
  "Palmtree",
  "Trees",
  "TreePine",
  "Flower2",
  "Leaf",
  "Mountain",
  "MountainSnow",
  "Waves",
  "Ship",
  "Sailboat",
  "Anchor",
  "Fish",
  "Bird",
  "Tent",
  "Binoculars",
  "Dumbbell",
  "Bike",
  "Footprints",
  "PersonStanding",
  "Accessibility",
  "Trophy",
  "Target",
  "Volleyball",
  "CircleDot",
  "Home",
  "House",
  "Building2",
  "Building",
  "Castle",
  "Hotel",
  "Bed",
  "BedDouble",
  "Sofa",
  "Armchair",
  "Lamp",
  "LampFloor",
  "DoorOpen",
  "Key",
  "KeyRound",
  "Lock",
  "LockKeyhole",
  "Shield",
  "ShieldCheck",
  "Eye",
  "Cctv",
  "Siren",
  "Bell",
  "Car",
  "CarFront",
  "Bus",
  "ParkingCircle",
  "ParkingSquare",
  "CircleParking",
  "Plane",
  "PlaneTakeoff",
  "MapPin",
  "Map",
  "Compass",
  "Navigation",
  "Route",
  "Signpost",
  "Ticket",
  "PawPrint",
  "Dog",
  "Cat",
  "Baby",
  "Heart",
  "HeartHandshake",
  "Users",
  "UserRound",
  "Smile",
  "Shirt",
  "WashingMachine",
  "Sparkles",
  "Brush",
  "SprayCan",
  "Trash2",
  "Check",
  "CheckCircle2",
  "CircleCheck",
  "Star",
  "Gift",
  "PartyPopper",
  "Cake",
  "Clock",
  "AlarmClock",
  "Calendar",
  "Mailbox",
  "Package",
  "ShoppingBag",
  "Store",
  "Wallet",
  "CreditCard",
  "Apple",
  "Cherry",
  "Grape",
  "Camera",
  "Image",
  "Images",
  "Video",
  "Mic",
  "Volume2",
  "Lightbulb",
  "Flashlight",
  "Fence",
  "Warehouse",
  "Factory",
  "Landmark",
  "Church",
  "School",
  "Hospital",
  "Stethoscope",
  "Pill",
  "LifeBuoy",
  "FireExtinguisher",
  "AlarmSmoke",
  "Cone",
  "HardHat",
  "Hammer",
  "Wrench",
  "Settings",
  "SlidersHorizontal",
  "Layers",
  "Grid3x3",
  "LayoutGrid",
  "PanelsTopLeft",
  "ArrowUpRight",
  "ExternalLink",
] as const;

const ALLOWED = new Set<string>(ALLOWED_AMENITY_ICON_KEYS);

async function ensureTable(pool: ReturnType<typeof getNeonPool>) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cms.amenity_icons (
      id text PRIMARY KEY,
      match_text text NOT NULL,
      icon_key text NOT NULL,
      label text,
      sort_order integer NOT NULL DEFAULT 0,
      enabled boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT NOW(),
      updated_at timestamptz NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS amenity_icons_match_text_uidx
      ON cms.amenity_icons (match_text)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS amenity_icons_enabled_idx
      ON cms.amenity_icons (enabled, sort_order)
  `);
}

function newId() {
  return `ami_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeMatch(value: unknown) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function normalizeIcon(value: unknown) {
  const key = String(value || "").trim();
  return ALLOWED.has(key) ? key : "Check";
}

export async function listAmenityIcons(opts: { enabledOnly?: boolean } = {}) {
  const pool = getNeonPool();
  await ensureTable(pool);
  const { rows } = await pool.query(
    opts.enabledOnly
      ? `SELECT * FROM cms.amenity_icons WHERE enabled = true
         ORDER BY length(match_text) DESC, sort_order ASC, match_text ASC`
      : `SELECT * FROM cms.amenity_icons
         ORDER BY length(match_text) DESC, sort_order ASC, match_text ASC`
  );
  return rows;
}

export async function seedAmenityIconsIfEmpty() {
  const pool = getNeonPool();
  await ensureTable(pool);
  const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM cms.amenity_icons`);
  if ((rows[0]?.n || 0) > 0) return { seeded: 0, already: rows[0].n };

  let seeded = 0;
  for (let i = 0; i < DEFAULT_AMENITY_ICONS.length; i++) {
    const row = DEFAULT_AMENITY_ICONS[i];
    await pool.query(
      `INSERT INTO cms.amenity_icons (id, match_text, icon_key, label, sort_order, enabled)
       VALUES ($1, $2, $3, $4, $5, true)
       ON CONFLICT (match_text) DO NOTHING`,
      [newId(), row.match_text, row.icon_key, row.match_text, i]
    );
    seeded += 1;
  }
  return { seeded, already: 0 };
}

export async function handleManageAmenityIcons(req: any, res: any, body: any = {}) {
  if (req.method !== "POST" && req.method !== "GET") {
    return json(res, 405, { error: "Method not allowed" });
  }

  const action = String(body?.action || req.query?.action || "list").toLowerCase();

  // Public/site reads can list enabled icons with any authenticated session.
  if (action === "list" || action === "list_enabled") {
    const gate = await requireSession(req);
    if ("error" in gate && gate.error) return json(res, gate.error, { error: gate.message });
    const enabledOnly = action === "list_enabled" || body?.enabled_only === true;
    await seedAmenityIconsIfEmpty();
    const items = await listAmenityIcons({ enabledOnly });
    return json(res, 200, { ok: true, items, allowed_icons: ALLOWED_AMENITY_ICON_KEYS });
  }

  const gate = await requireAdmin(req);
  if ("error" in gate && gate.error) return json(res, gate.error, { error: gate.message });

  const pool = getNeonPool();
  await ensureTable(pool);

  if (action === "seed") {
    const result = await seedAmenityIconsIfEmpty();
    const items = await listAmenityIcons();
    return json(res, 200, { ok: true, ...result, items, allowed_icons: ALLOWED_AMENITY_ICON_KEYS });
  }

  if (action === "upsert") {
    const matchText = normalizeMatch(body?.match_text);
    const iconKey = normalizeIcon(body?.icon_key);
    if (!matchText) return json(res, 400, { error: "match_text is required" });
    const id = String(body?.id || "").trim() || newId();
    const label = String(body?.label || matchText).trim() || matchText;
    const sortOrder = Number.isFinite(Number(body?.sort_order)) ? Number(body.sort_order) : 0;
    const enabled = body?.enabled === false ? false : true;

    try {
      const { rows } = await pool.query(
        `INSERT INTO cms.amenity_icons (id, match_text, icon_key, label, sort_order, enabled, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (id) DO UPDATE SET
           match_text = EXCLUDED.match_text,
           icon_key = EXCLUDED.icon_key,
           label = EXCLUDED.label,
           sort_order = EXCLUDED.sort_order,
           enabled = EXCLUDED.enabled,
           updated_at = NOW()
         RETURNING *`,
        [id, matchText, iconKey, label, sortOrder, enabled]
      );
      return json(res, 200, { ok: true, item: rows[0] });
    } catch (e: any) {
      if (String(e?.code) === "23505") {
        return json(res, 409, { error: "An icon mapping with that match text already exists." });
      }
      throw e;
    }
  }

  if (action === "delete") {
    const id = String(body?.id || "").trim();
    if (!id) return json(res, 400, { error: "id is required" });
    await pool.query(`DELETE FROM cms.amenity_icons WHERE id = $1`, [id]);
    return json(res, 200, { ok: true, deleted: id });
  }

  return json(res, 400, { error: `Unknown action: ${action}` });
}
