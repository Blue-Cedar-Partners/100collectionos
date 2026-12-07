/**
 * Amenity icon catalog for property pages (portal admin + public site).
 * Icons are Lucide component names stored in cms.amenity_icons.
 */
import { base44 } from "@/api/base44Client";

export const AMENITY_ICON_OPTIONS = [
  "Wifi",
  "Tv",
  "Wind",
  "Coffee",
  "Droplets",
  "Waves",
  "Flame",
  "Gamepad2",
  "Car",
  "Shield",
  "Key",
  "Phone",
  "Camera",
  "Music",
  "Sun",
  "Moon",
  "Zap",
  "Check",
  "Home",
  "UtensilsCrossed",
  "ChefHat",
  "PawPrint",
  "Mountain",
  "Palmtree",
  "Monitor",
  "Building2",
  "Dumbbell",
  "Bath",
  "Bike",
  "Flower2",
  "Wine",
  "ParkingCircle",
  "Snowflake",
  "Dog",
  "Speaker",
  "Apple",
  "CircleDot",
];

export async function manageAmenityIcons(payload) {
  const res = await base44.functions.invoke("manageAmenityIcons", payload);
  return res?.data || res;
}

export function resolveAmenityIconKey(amenity, mappings = []) {
  const text = String(amenity || "").toLowerCase();
  if (!text) return "Check";
  const enabled = (mappings || []).filter((m) => m && m.enabled !== false);
  // Prefer longer match_text (already sorted server-side, but be safe).
  const sorted = [...enabled].sort(
    (a, b) => String(b.match_text || "").length - String(a.match_text || "").length
  );
  for (const row of sorted) {
    const needle = String(row.match_text || "").toLowerCase();
    if (!needle || needle === "default") continue;
    if (text.includes(needle)) return row.icon_key || "Check";
  }
  const fallback = enabled.find((m) => String(m.match_text || "").toLowerCase() === "default");
  return fallback?.icon_key || "Check";
}
