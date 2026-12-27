/**
 * cms.properties (and Base44 Property) store the same copy on two column names.
 * Admin Property Detail writes the public-site names (`why_onehundred`,
 * `unique_feature`, `excerpt`, `text`). Approvals and partner forms write the
 * portal names (`why_100_collection`, `unique_features`, `short_summary`,
 * `description`). A clear must update both, or the leftover alias comes back
 * on the next read or Base44 → CMS sync.
 */

export const CMS_PROPERTY_TEXT_ALIASES = [
  ["why_onehundred", "why_100_collection"],
  ["unique_feature", "unique_features"],
  ["excerpt", "short_summary"],
  ["text", "description"],
];

export const CMS_CLEARABLE_TEXT_FIELDS = new Set([
  "why_onehundred",
  "why_100_collection",
  "unique_feature",
  "unique_features",
  "excerpt",
  "short_summary",
  "text",
  "description",
  "headline",
  "seo_title",
  "seo_description",
  "best_fit_guest",
  "design_style_notes",
]);

function hasOwn(obj, key) {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
}

function emptyToNull(value) {
  if (value == null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? value : null;
  }
  return value;
}

/** Copy a written alias onto its pair so clears and edits stay in sync. */
export function expandCmsPropertyTextAliases(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const next = { ...data };
  for (const [canonical, alias] of CMS_PROPERTY_TEXT_ALIASES) {
    const hasCanonical = hasOwn(next, canonical);
    const hasAlias = hasOwn(next, alias);
    if (hasCanonical && !hasAlias) next[alias] = next[canonical];
    else if (hasAlias && !hasCanonical) next[canonical] = next[alias];
  }
  return next;
}

/**
 * Read helper. An explicit empty string is a cleared value and does not fall
 * back to the alias. Null still falls back so older rows that only filled one
 * column keep displaying.
 */
export function readAliasedCmsText(primary, alias) {
  if (typeof primary === "string") return primary;
  if (primary != null) return String(primary);
  if (typeof alias === "string") return alias || null;
  if (alias != null) return String(alias);
  return null;
}

/**
 * Value to write during Base44 → CMS sync. Undefined means "not on this
 * record". When both aliases are present, a clear only sticks if both are
 * empty — Property writes expand aliases so that is the normal case.
 */
export function pickSyncedAliasedText(primary, alias) {
  const hasPrimary = primary !== undefined;
  const hasAlias = alias !== undefined;
  if (!hasPrimary && !hasAlias) return undefined;
  const primaryText = hasPrimary ? emptyToNull(primary) : undefined;
  const aliasText = hasAlias ? emptyToNull(alias) : undefined;
  if (hasPrimary && hasAlias) {
    if (!primaryText && !aliasText) return null;
    return primaryText || aliasText;
  }
  return hasPrimary ? primaryText : aliasText;
}
