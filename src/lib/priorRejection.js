/** Shared matching for "previously rejected" applications. Pure helpers, no I/O. */

export function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

/** Host + path, ignoring protocol, www, query, hash, and trailing slash. */
export function normalizeListingUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const url = new URL(withProto);
    const host = url.hostname.replace(/^www\./, "").toLowerCase();
    let path = url.pathname || "";
    try {
      path = decodeURIComponent(path);
    } catch {
      /* keep the raw path */
    }
    path = path.replace(/\/+$/, "").toLowerCase();
    return `${host}${path}`;
  } catch {
    return raw
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("?")[0]
      .split("#")[0]
      .replace(/\/+$/, "");
  }
}

export function listingKeysFromApplication(app) {
  const keys = new Set();
  const add = (value) => {
    const key = normalizeListingUrl(value);
    if (key) keys.add(key);
  };
  add(app?.listing_url);
  const props = Array.isArray(app?.submitted_properties) ? app.submitted_properties : [];
  for (const prop of props) add(prop?.listing_url || prop?.url);
  return [...keys];
}

export function toIso(value) {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function toMs(value) {
  const iso = toIso(value);
  return iso ? new Date(iso).getTime() : 0;
}

function rejectionMoment(record) {
  const data = record?.data && typeof record.data === "object" && !Array.isArray(record.data)
    ? record.data
    : record || {};
  return (
    toIso(data.rejected_at) ||
    toIso(record?.updated_date) ||
    toIso(data.updated_date) ||
    toIso(record?.created_date) ||
    toIso(data.created_date)
  );
}

/**
 * Pick the best earlier rejected row for an inbound application.
 * Rows are `{ id, data, created_date, updated_date }` already limited to the same email.
 * A shared listing URL wins over a newer email-only match.
 */
export function pickPriorRejection(rows, application) {
  const urls = new Set(listingKeysFromApplication(application));
  const ranked = [];
  for (const row of rows || []) {
    if (!row?.id) continue;
    const data = row.data && typeof row.data === "object" ? row.data : {};
    if (String(data.status || "") !== "rejected") continue;
    const rowUrls = listingKeysFromApplication(data);
    ranked.push({
      id: row.id,
      urlMatch: rowUrls.some((key) => urls.has(key)),
      rejectedAt: rejectionMoment(row),
      reason: String(data.admin_notes || "").trim(),
    });
  }
  ranked.sort((a, b) => {
    if (a.urlMatch !== b.urlMatch) return a.urlMatch ? -1 : 1;
    return String(b.rejectedAt || "").localeCompare(String(a.rejectedAt || ""));
  });
  const best = ranked[0];
  if (!best) return null;
  return {
    id: best.id,
    rejectedAt: best.rejectedAt,
    reason: best.reason,
    matchedOn: best.urlMatch ? "email_and_listing_url" : "email",
  };
}

/**
 * What the admin UI should show for a loaded application.
 * Prefers a rejected record already in the list (so notes stay current).
 * Falls back to fields stamped at intake when the earlier record is not loaded.
 */
export function priorRejectionFor(app, applications) {
  if (!app?.id) return null;
  const email = normalizeEmail(app.email);
  const createdMs = toMs(app.created_date);
  const candidates = [];
  for (const other of applications || []) {
    if (!other || other.id === app.id || other.status !== "rejected") continue;
    if (!email || normalizeEmail(other.email) !== email) continue;
    const earlierSubmission = createdMs && toMs(other.created_date) && toMs(other.created_date) < createdMs;
    const rejectedBeforeArrival = createdMs && toMs(other.rejected_at) && toMs(other.rejected_at) <= createdMs;
    const stamped = app.prior_rejection_application_id === other.id;
    if (!earlierSubmission && !rejectedBeforeArrival && !stamped) continue;
    candidates.push(other);
  }

  if (candidates.length) {
    const urls = new Set(listingKeysFromApplication(app));
    candidates.sort((a, b) => {
      const aUrl = listingKeysFromApplication(a).some((key) => urls.has(key));
      const bUrl = listingKeysFromApplication(b).some((key) => urls.has(key));
      if (aUrl !== bUrl) return aUrl ? -1 : 1;
      const at = toIso(a.rejected_at) || toIso(a.updated_date) || toIso(a.created_date) || "";
      const bt = toIso(b.rejected_at) || toIso(b.updated_date) || toIso(b.created_date) || "";
      return bt.localeCompare(at);
    });
    const best = candidates[0];
    const urlMatch = listingKeysFromApplication(best).some((key) => urls.has(key));
    return {
      applicationId: best.id,
      rejectedAt: toIso(best.rejected_at) || toIso(best.updated_date) || toIso(best.created_date),
      reason: String(best.admin_notes || "").trim(),
      matchedOn: urlMatch ? "email_and_listing_url" : "email",
      applicantName: best.full_name || "",
    };
  }

  if (
    app.previously_rejected &&
    app.prior_rejection_application_id &&
    app.prior_rejection_application_id !== app.id
  ) {
    return {
      applicationId: app.prior_rejection_application_id,
      rejectedAt: toIso(app.prior_rejection_at),
      reason: String(app.prior_rejection_reason || "").trim(),
      matchedOn: app.prior_rejection_matched_on === "email_and_listing_url" ? "email_and_listing_url" : "email",
      applicantName: "",
    };
  }
  return null;
}
