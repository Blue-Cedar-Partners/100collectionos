/**
 * Neon-local linkSubmissionToProperty.
 * Creates/links base44.property and syncs Neon cms.properties (SoT).
 */
import { getNeonPool, json, newId } from "./neon-db.js";
import { requireAdmin } from "./require-session.js";
import {
  buildPropertyFromSubmission,
  insertPropertyAndSyncCms,
  patchPropertyAndSyncCms,
} from "./property-mapping.js";

export async function handleLinkSubmissionToProperty(req: any, res: any, body: any = {}) {
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });

  const gate = await requireAdmin(req);
  if ("error" in gate && gate.error) return json(res, gate.error, { error: gate.message });
  const actorEmail = String((gate as any).user?.email || (gate as any).session?.user?.email || "").trim();

  const submissionId = String(body?.submissionId || "").trim();
  if (!submissionId) return json(res, 400, { error: "submissionId required" });

  const pool = getNeonPool();
  const { rows } = await pool.query(
    `SELECT id, data FROM base44.property_submission
     WHERE id = $1 OR data->>'id' = $1
     LIMIT 1`,
    [submissionId]
  );
  if (!rows[0]) return json(res, 404, { error: "Submission not found" });

  const submission = {
    ...(rows[0].data && typeof rows[0].data === "object" ? rows[0].data : {}),
    id: rows[0].id,
  };

  let partnerId = submission.partner_id || null;
  let partnerName = submission.partner_name || null;
  if (!partnerId && submission.partner_email) {
    const { rows: partners } = await pool.query(
      `SELECT id, data FROM base44.partner
       WHERE lower(data->>'primary_contact_email') = lower($1)
       LIMIT 1`,
      [String(submission.partner_email)]
    );
    if (partners[0]) {
      partnerId = partners[0].id;
      const pdata = partners[0].data && typeof partners[0].data === "object" ? partners[0].data : {};
      partnerName = pdata.partner_name || partnerName;
    }
  }

  if (submission.source_property_id) {
    const propertyId = String(submission.source_property_id);
    const { rows: props } = await pool.query(
      `SELECT id, data FROM base44.property WHERE id = $1 OR data->>'id' = $1 LIMIT 1`,
      [propertyId]
    );
    if (props[0]) {
      const prop = {
        ...(props[0].data && typeof props[0].data === "object" ? props[0].data : {}),
        id: props[0].id,
      };
      const patch: Record<string, any> = {};
      if (partnerId && prop.partner_id !== partnerId) patch.partner_id = partnerId;
      if (partnerName && prop.partner_name !== partnerName) patch.partner_name = partnerName;
      if (Object.keys(patch).length) {
        await patchPropertyAndSyncCms(pool, props[0].id, patch);
      }
      return json(res, 200, {
        ok: true,
        property_id: props[0].id,
        created: false,
        partner_id: partnerId,
      });
    }
  }

  const propertyData = buildPropertyFromSubmission(
    { ...submission, reviewed_by: actorEmail || submission.reviewed_by },
    { source: "link" }
  );
  propertyData.status = "draft";
  propertyData.onboarding_status = "in_progress";
  propertyData.photography_status = Array.isArray(submission.photo_urls) && submission.photo_urls.length
    ? "completed"
    : "not_started";
  propertyData.portal_visible = false;
  propertyData.partner_id = partnerId;
  propertyData.partner_name = partnerName;

  const created = await insertPropertyAndSyncCms(pool, propertyData);

  await pool.query(
    `UPDATE base44.property_submission
     SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb, updated_date = now()
     WHERE id = $1`,
    [rows[0].id, JSON.stringify({ source_property_id: created.id })]
  );

  try {
    const auditId = newId();
    await pool.query(
      `INSERT INTO base44.audit_entry (id, created_date, updated_date, data)
       VALUES ($1, now(), now(), $2::jsonb)`,
      [
        auditId,
        JSON.stringify({
          id: auditId,
          actor_email: actorEmail || "admin",
          actor_role: "admin",
          action: "Linked submission to Property",
          entity_type: "PropertySubmission",
          entity_id: rows[0].id,
          property_name: submission.property_name,
          partner_name: partnerName,
          created_date: new Date().toISOString(),
        }),
      ]
    );
  } catch {
    /* non-fatal */
  }

  return json(res, 200, {
    ok: true,
    property_id: created.id,
    created: true,
    partner_id: partnerId,
  });
}
