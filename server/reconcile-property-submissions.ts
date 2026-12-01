/**
 * Neon-local reconcilePropertySubmissions.
 * Ensures approved submissions have a base44.property + cms.properties row.
 */
import { getNeonPool, json, newId } from "./neon-db.js";
import { requireAdmin } from "./require-session.js";
import { buildPropertyFromSubmission, insertPropertyAndSyncCms } from "./property-mapping.js";

const POST_REVIEW_STATUSES = new Set(["approved", "licensed", "billed", "active"]);

function normalizeName(s: unknown) {
  return String(s || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export async function handleReconcilePropertySubmissions(req: any, res: any, _body: any = {}) {
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });

  // Manual UI calls need admin; scheduled automation may have no session.
  const gate = await requireAdmin(req);
  if ("error" in gate && gate.error === 403) {
    return json(res, 403, { error: "Admin only" });
  }

  const pool = getNeonPool();
  const { rows: submissions } = await pool.query(
    `SELECT id, data FROM base44.property_submission
     ORDER BY created_date DESC NULLS LAST
     LIMIT 2000`
  );
  const { rows: properties } = await pool.query(
    `SELECT id, data FROM base44.property
     ORDER BY created_date DESC NULLS LAST
     LIMIT 5000`
  );

  const propertyIdSet = new Set(properties.map((p) => p.id));
  const propertyMap = new Map<string, { id: string; data: any }>();
  for (const p of properties) {
    const data = p.data && typeof p.data === "object" ? p.data : {};
    const key = `${data.partner_id || ""}|${normalizeName(data.property_name)}`;
    if (!propertyMap.has(key)) propertyMap.set(key, { id: p.id, data });
  }

  const details: any[] = [];
  const errors: any[] = [];
  let created = 0;
  let relinked = 0;
  let orphanedFound = 0;

  for (const row of submissions) {
    const s = {
      ...(row.data && typeof row.data === "object" ? row.data : {}),
      id: row.id,
    };
    if (!POST_REVIEW_STATUSES.has(String(s.status || ""))) continue;
    if (s.source_property_id && propertyIdSet.has(String(s.source_property_id))) continue;

    orphanedFound += 1;
    try {
      let existing: { id: string; data: any } | null = null;
      if (s.partner_id) {
        const key = `${s.partner_id}|${normalizeName(s.property_name)}`;
        existing = propertyMap.get(key) || null;
      }

      if (existing) {
        await pool.query(
          `UPDATE base44.property_submission
           SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb, updated_date = now()
           WHERE id = $1`,
          [row.id, JSON.stringify({ source_property_id: existing.id })]
        );
        relinked += 1;
        details.push({ submission_id: row.id, action: "relinked", property_id: existing.id });
      } else {
        const propertyData = buildPropertyFromSubmission(s, { source: "reconciliation" });
        const newProperty = await insertPropertyAndSyncCms(pool, propertyData);
        await pool.query(
          `UPDATE base44.property_submission
           SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb, updated_date = now()
           WHERE id = $1`,
          [row.id, JSON.stringify({ source_property_id: newProperty.id })]
        );
        propertyIdSet.add(newProperty.id);
        const key = `${newProperty.partner_id || ""}|${normalizeName(newProperty.property_name)}`;
        propertyMap.set(key, { id: newProperty.id, data: newProperty });
        created += 1;
        details.push({ submission_id: row.id, action: "created", property_id: newProperty.id });
      }
    } catch (err: any) {
      errors.push({ submission_id: row.id, error: err?.message || String(err) });
    }
  }

  const orphanProperties = properties.filter((p) => {
    const data = p.data && typeof p.data === "object" ? p.data : {};
    const sb = data.supabase_property_id;
    return (
      String(data.status || "").toLowerCase() === "active" &&
      (!sb || sb === "null" || sb === "undefined")
    );
  });

  if (orphanProperties.length > 0) {
    try {
      const dedupKey = "orphan_properties_report";
      const { rows: existing } = await pool.query(
        `SELECT id FROM base44.portal_notification WHERE data->>'dedup_key' = $1 LIMIT 1`,
        [dedupKey]
      );
      if (!existing[0]) {
        const notifId = newId();
        await pool.query(
          `INSERT INTO base44.portal_notification
           (id, created_date, updated_date, created_by, created_by_id, is_sample, data, imported_at)
           VALUES ($1, now(), now(), NULL, NULL, false, $2::jsonb, now())`,
          [
            notifId,
            JSON.stringify({
              id: notifId,
              recipient_email: "buck@theonehundredcollection.com",
              recipient_role: "admin",
              type: "general",
              title: `${orphanProperties.length} orphaned properties need Supabase sync review`,
              message: `${orphanProperties.length} active Properties have no Supabase link. Review in Admin Hub → Orphaned Properties.`,
              is_read: false,
              dedup_key: dedupKey,
              link: "/admin/hub?tab=orphans",
              created_date: new Date().toISOString(),
            }),
          ]
        );
      }
    } catch (e: any) {
      console.warn("[reconcilePropertySubmissions] orphan alert failed:", e?.message || e);
    }
  }

  const summary = {
    success: true,
    orphaned_found: orphanedFound,
    created,
    relinked_to_existing: relinked,
    orphans_detected: orphanProperties.length,
    errors,
    details,
  };
  console.log("[reconcilePropertySubmissions]", JSON.stringify({ ...summary, details: details.length }));
  return json(res, 200, summary);
}
