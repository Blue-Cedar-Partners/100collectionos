/**
 * Shared helper to call the supabaseData backend function.
 * Usage: supabaseQuery({ table: 'partners', action: 'list', filters: { status: 'live' } })
 */
import { base44 } from "@/api/base44Client";

export async function supabaseQuery(payload) {
  const res = await base44.functions.invoke("supabaseData", payload);
  return res.data;
}

/**
 * Returns a loadable image URL, or null for retired Supabase storage links and
 * bare file names (those images now live in Vercel Blob via image_metadata.public_url).
 */
export function normalizeStorageUrl(url) {
  if (!url || typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!/^https?:\/\//.test(trimmed)) return null;
  if (/supabase\.co\/storage\//.test(trimmed)) return null;
  return trimmed;
}

/**
 * Returns the display URL for an image_metadata row.
 * storage_path is only a file-name key (for alt text); public_url holds the Blob copy.
 */
export function imageUrlFromMetadata(img) {
  if (!img) return null;
  return normalizeStorageUrl(img.public_url) || normalizeStorageUrl(img.original_url);
}

// Convenience wrappers
export const sb = {
  list: (table, filters, search, limit) => supabaseQuery({ table, action: "list", filters, search, limit }),
  get: (table, id) => supabaseQuery({ table, action: "get", id }),
  create: (table, data) => supabaseQuery({ table, action: "create", data }),
  update: (table, id, data) => supabaseQuery({ table, action: "update", id, data }),
  delete: (table, id) => supabaseQuery({ table, action: "delete", id }),
  bulkCreate: (table, data) => supabaseQuery({ table, action: "bulk_create", data }),
};