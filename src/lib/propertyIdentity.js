/**
 * Property identity helpers.
 *
 * Partner booking / listing URLs are not unique — two different properties can
 * share the same Guesty (or other) URL. Sync, lookup, and merge must match by
 * explicit ids first. URL fallback is only allowed when the candidate row is
 * the same property (no conflicting id, and a compatible name).
 */

export function asIdentityString(value) {
  if (value == null) return "";
  const s = String(value).trim();
  if (!s || s === "null" || s === "undefined") return "";
  return s;
}

export function normalizePropertyName(value) {
  return asIdentityString(value)
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, "");
}

export function normalizeListingUrl(value) {
  const raw = asIdentityString(value);
  if (!raw) return "";
  return raw.replace(/\/+$/, "").split("?")[0].split("#")[0];
}

export function listingUrlsMatch(a, b) {
  const left = normalizeListingUrl(a);
  const right = normalizeListingUrl(b);
  if (!left || !right) return false;
  return left === right || left.toLowerCase() === right.toLowerCase();
}

export function looksLikeListingUrl(value) {
  const s = asIdentityString(value);
  return /^https?:\/\//i.test(s) || s.startsWith("/destinations/");
}

function stripPrefixedId(value, prefix) {
  const s = asIdentityString(value);
  if (!s.startsWith(prefix)) return "";
  return s.slice(prefix.length);
}

export function propertyNameOf(row) {
  if (!row || typeof row !== "object") return "";
  return (
    asIdentityString(row.property_name) ||
    asIdentityString(row.name) ||
    asIdentityString(row.title)
  );
}

export function listingUrlsOf(row) {
  if (!row || typeof row !== "object") return [];
  const urls = [row.listing_url, row.vrm_url, row.url]
    .map((value) => normalizeListingUrl(value))
    .filter(Boolean);
  return [...new Set(urls)];
}

export function rowBase44Id(row) {
  if (!row || typeof row !== "object") return "";
  const explicit = asIdentityString(row.base44_property_id).replace(/^base44:/, "");
  if (explicit) return explicit;
  const fromId = stripPrefixedId(row.id, "base44:");
  if (fromId) return fromId;
  const source = asIdentityString(row.source_id);
  if (source && !/^\d+$/.test(source) && !source.includes(":")) return source;
  const rawId = asIdentityString(row.id);
  if (rawId && !rawId.includes(":") && !/^\d+$/.test(rawId) && !looksLikeListingUrl(rawId)) {
    return rawId;
  }
  return "";
}

export function rowSupabaseId(row) {
  if (!row || typeof row !== "object") return "";
  const explicit = asIdentityString(row.supabase_property_id).replace(/^supabase:/, "");
  if (explicit) return explicit;
  const fromId = stripPrefixedId(row.id, "supabase:");
  if (fromId) return fromId;
  const fromUnderscore = asIdentityString(row._supabaseRowId);
  if (fromUnderscore) return fromUnderscore;
  const rowId = asIdentityString(row.row_id);
  const rawId = asIdentityString(row.id);
  const cmsPrefixed = rawId.startsWith("base44:") || rawId.startsWith("supabase:");
  if (!cmsPrefixed && rawId && /^\d+$/.test(rawId)) return rawId;
  if (!cmsPrefixed && rowId && /^\d+$/.test(rowId) && !rowBase44Id({ ...row, id: "", source_id: row.source_id })) {
    return rowId;
  }
  return "";
}

export function incomingBase44Id(incoming) {
  if (!incoming || typeof incoming !== "object") return "";
  return (
    asIdentityString(incoming.base44Id).replace(/^base44:/, "") ||
    asIdentityString(incoming.base44_property_id).replace(/^base44:/, "") ||
    rowBase44Id(incoming)
  );
}

export function incomingSupabaseId(incoming) {
  if (!incoming || typeof incoming !== "object") return "";
  return (
    asIdentityString(incoming.supabaseId).replace(/^supabase:/, "") ||
    asIdentityString(incoming.supabase_property_id).replace(/^supabase:/, "") ||
    rowSupabaseId(incoming)
  );
}

export function incomingCmsId(incoming) {
  if (!incoming || typeof incoming !== "object") return "";
  const explicit = asIdentityString(incoming.cmsId) || asIdentityString(incoming.cms_id);
  if (explicit) return explicit;
  const rawId = asIdentityString(incoming.id);
  if (rawId.startsWith("base44:") || rawId.startsWith("supabase:")) return rawId;
  const base44Id = incomingBase44Id(incoming);
  if (base44Id) return `base44:${base44Id}`;
  const supabaseId = incomingSupabaseId(incoming);
  if (supabaseId) return `supabase:${supabaseId}`;
  return "";
}

export function identityIdsConflict(incoming, row) {
  const inBase44 = incomingBase44Id(incoming);
  const rowBase44 = rowBase44Id(row);
  if (inBase44 && rowBase44 && inBase44 !== rowBase44) return true;

  const inSupabase = incomingSupabaseId(incoming);
  const rowSupabase = rowSupabaseId(row);
  if (inSupabase && rowSupabase && inSupabase !== rowSupabase) return true;

  return false;
}

export function namesMatch(incoming, row) {
  const left = normalizePropertyName(propertyNameOf(incoming));
  const right = normalizePropertyName(propertyNameOf(row));
  return Boolean(left && right && left === right);
}

export function namesConflict(incoming, row) {
  const left = normalizePropertyName(propertyNameOf(incoming));
  const right = normalizePropertyName(propertyNameOf(row));
  return Boolean(left && right && left !== right);
}

export function rowMatchesIdentity(incoming, row) {
  if (!incoming || !row) return false;
  const cmsId = incomingCmsId(incoming);
  const rowId = asIdentityString(row.id);
  if (cmsId && rowId && cmsId === rowId) return true;

  const inBase44 = incomingBase44Id(incoming);
  const rowBase44 = rowBase44Id(row);
  if (inBase44 && rowBase44 && inBase44 === rowBase44) return true;
  if (inBase44 && (rowId === inBase44 || rowId === `base44:${inBase44}`)) return true;
  if (inBase44 && asIdentityString(row.base44_property_id) === inBase44) return true;

  const inSupabase = incomingSupabaseId(incoming);
  const rowSupabase = rowSupabaseId(row);
  if (inSupabase && rowSupabase && inSupabase === rowSupabase) return true;
  if (inSupabase && (rowId === inSupabase || rowId === `supabase:${inSupabase}`)) return true;
  if (inSupabase && asIdentityString(row.supabase_property_id) === inSupabase) return true;
  if (inSupabase && asIdentityString(row.row_id) === inSupabase) return true;

  return false;
}

export function rowSharesListingUrl(incoming, row) {
  const incomingUrls = listingUrlsOf(incoming);
  if (!incomingUrls.length) return false;
  const rowUrls = listingUrlsOf(row);
  return incomingUrls.some((url) => rowUrls.some((other) => listingUrlsMatch(url, other)));
}

/**
 * URL fallback is allowed only for the same property:
 * - no conflicting base44 / supabase id
 * - matching normalized name when both names are present
 * - if a name is missing, the URL must uniquely identify one candidate row
 */
export function canUseUrlFallback(incoming, row, { urlMatchCount = 1 } = {}) {
  if (!incoming || !row) return false;
  if (identityIdsConflict(incoming, row)) return false;
  if (namesConflict(incoming, row)) return false;
  if (namesMatch(incoming, row)) return true;
  return urlMatchCount === 1;
}

function preferCanonicalRow(rows) {
  return [...rows].sort((a, b) => {
    const rank = (row) => {
      const id = asIdentityString(row?.id);
      if (id.startsWith("base44:")) return 0;
      if (id.startsWith("supabase:")) return 1;
      return 2;
    };
    return rank(a) - rank(b);
  })[0] || null;
}

/**
 * Pick the existing row that belongs to `incoming`.
 * Identity matches win. URL matches are used only when identity is compatible.
 */
export function pickMatchingPropertyRow(rows, incoming) {
  const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
  if (!list.length || !incoming) return null;

  const identityHits = list.filter((row) => rowMatchesIdentity(incoming, row));
  if (identityHits.length) return preferCanonicalRow(identityHits);

  const urlHits = list.filter((row) => rowSharesListingUrl(incoming, row));
  const compatible = urlHits.filter((row) =>
    canUseUrlFallback(incoming, row, { urlMatchCount: urlHits.length })
  );
  if (!compatible.length) return null;
  return preferCanonicalRow(compatible);
}

/** Index portal properties so a shared listing URL cannot silently win. */
export function indexPropertiesForMatch(rows) {
  const byBase44Id = new Map();
  const bySupabaseId = new Map();
  const byUrl = new Map();
  for (const row of rows || []) {
    if (!row) continue;
    const base44Id = rowBase44Id(row) || asIdentityString(row.id);
    if (base44Id) byBase44Id.set(base44Id, row);
    const supabaseId = asIdentityString(row.supabase_property_id) || rowSupabaseId(row);
    if (supabaseId && supabaseId !== "null" && supabaseId !== "undefined") {
      bySupabaseId.set(supabaseId, row);
    }
    for (const url of listingUrlsOf(row)) {
      const key = url.toLowerCase();
      const list = byUrl.get(key) || [];
      list.push(row);
      byUrl.set(key, list);
    }
  }
  return { byBase44Id, bySupabaseId, byUrl };
}

export function matchIndexedProperty(target, index) {
  if (!target || !index) return null;
  const base44Id =
    asIdentityString(target.base44_property_id) ||
    stripPrefixedId(target.id, "base44:") ||
    "";
  if (base44Id && index.byBase44Id.get(base44Id)) return index.byBase44Id.get(base44Id);

  const supabaseId = asIdentityString(target.supabase_property_id) || rowSupabaseId(target);
  if (supabaseId && index.bySupabaseId.get(supabaseId)) return index.bySupabaseId.get(supabaseId);

  for (const url of listingUrlsOf(target)) {
    const candidates = index.byUrl.get(url.toLowerCase()) || [];
    const match = pickMatchingPropertyRow(candidates, target);
    if (match) return match;
  }
  return null;
}
