/**
 * Neon-local manageOffboarding.
 * Replaces the Base44-cloud function so property lifecycle writes hit Neon
 * base44.property + cms.properties (SoT), then mirrors via syncPropertyToSupabase.
 */
import { getNeonPool, json, newId } from "./neon-db.js";
import { requireAdmin, requireSession } from "./require-session.js";

function asString(value: unknown) {
  if (value == null) return "";
  return String(value).trim();
}

async function loadProperty(rawId: string, hints: Record<string, unknown> = {}) {
  const pool = getNeonPool();
  const id = asString(rawId);
  if (!id) return null;

  const { rows: byId } = await pool.query(
    `SELECT id, data FROM base44.property
     WHERE id = $1 OR data->>'id' = $1
     LIMIT 1`,
    [id]
  );
  if (byId[0]) {
    const data = byId[0].data && typeof byId[0].data === "object" ? byId[0].data : {};
    return { id: byId[0].id, data: { ...data, id: byId[0].id } };
  }

  const { rows: bySb } = await pool.query(
    `SELECT id, data FROM base44.property
     WHERE data->>'supabase_property_id' = $1
     LIMIT 1`,
    [id]
  );
  if (bySb[0]) {
    const data = bySb[0].data && typeof bySb[0].data === "object" ? bySb[0].data : {};
    return { id: bySb[0].id, data: { ...data, id: bySb[0].id } };
  }

  const urls = [hints.listing_url, hints.vrm_url, hints.url]
    .map((u) => asString(u))
    .filter(Boolean);
  const hintName = asString(hints.property_name);
  for (const url of urls) {
    const { rows } = await pool.query(
      `SELECT id, data FROM base44.property
       WHERE data->>'listing_url' = $1 OR data->>'vrm_url' = $1`,
      [url]
    );
    const candidates = rows.map((row) => {
      const data = row.data && typeof row.data === "object" ? row.data : {};
      return { ...data, id: row.id };
    });
    const { pickMatchingPropertyRow } = await import("../src/lib/propertyIdentity.js");
    const matched = pickMatchingPropertyRow(candidates, {
      property_name: hintName,
      listing_url: url,
      vrm_url: url,
    });
    if (matched) {
      return { id: matched.id, data: { ...matched, id: matched.id } };
    }
  }

  const propertyName = asString(hints.property_name);
  const partnerName = asString(hints.partner_name);
  if (propertyName && partnerName) {
    const { rows } = await pool.query(
      `SELECT id, data FROM base44.property
       WHERE data->>'property_name' = $1 AND data->>'partner_name' = $2
       LIMIT 1`,
      [propertyName, partnerName]
    );
    if (rows[0]) {
      const data = rows[0].data && typeof rows[0].data === "object" ? rows[0].data : {};
      return { id: rows[0].id, data: { ...data, id: rows[0].id } };
    }
  }

  return null;
}

async function patchProperty(propertyId: string, patch: Record<string, unknown>) {
  const pool = getNeonPool();
  const payload = { ...patch, updated_date: new Date().toISOString() };
  const { rows } = await pool.query(
    `UPDATE base44.property
     SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb,
         updated_date = now()
     WHERE id = $1
     RETURNING id, data`,
    [propertyId, JSON.stringify(payload)]
  );
  if (!rows[0]) throw new Error("Property not found");
  const data = rows[0].data && typeof rows[0].data === "object" ? rows[0].data : {};
  const record = { ...data, id: rows[0].id };

  // Neon cms.properties is SoT for public pages.
  try {
    const { syncPropertyRecordToCms } = await import("./sync-property-to-cms.js");
    await syncPropertyRecordToCms(record, {
      base44Id: propertyId,
      supabaseId: record.supabase_property_id || null,
    });
  } catch (e: any) {
    console.warn("[manageOffboarding] cms sync failed:", e?.message || e);
  }

  // Mirror to propertiesbase44 (+ remote) via local Neon handler.
  try {
    const { handleSyncPropertyToSupabase } = await import("./sync-property-to-supabase.js");
    const fakeReq = { method: "POST" };
    const fakeRes = {
      statusCode: 200,
      setHeader() {},
      end() {},
    };
    await handleSyncPropertyToSupabase(fakeReq, fakeRes, {
      action: "sync_property",
      id: propertyId,
    });
  } catch (e: any) {
    console.warn("[manageOffboarding] syncPropertyToSupabase failed (non-fatal):", e?.message || e);
  }

  // Temporary offline / terminated should leave partner showcases.
  const status = String(record.status || "").toLowerCase();
  const off = String(record.offboarding_status || "").toLowerCase();
  if (status === "inactive" || off === "temporary_offline" || off === "terminated") {
    try {
      const { removePropertyFromPartnerShowcase } = await import("./showcase-visibility.js");
      await removePropertyFromPartnerShowcase({
        partnerName: record.partner_name,
        propertyName: record.property_name || record.name,
        listingUrl: record.listing_url || record.vrm_url || record.url,
      });
    } catch (e: any) {
      console.warn("[manageOffboarding] showcase removal failed:", e?.message || e);
    }
  }

  return record;
}

async function writeAudit(entry: Record<string, unknown>) {
  const pool = getNeonPool();
  const id = newId();
  const data = { ...entry, id, created_date: new Date().toISOString() };
  await pool.query(
    `INSERT INTO base44.audit_entry (id, created_date, updated_date, data)
     VALUES ($1, now(), now(), $2::jsonb)
     ON CONFLICT (id) DO NOTHING`,
    [id, JSON.stringify(data)]
  ).catch((e: any) => console.warn("[manageOffboarding] audit write failed:", e?.message || e));
}

async function notifyAdmin(payload: Record<string, unknown>) {
  try {
    // Prefer local notification path when available.
    const { handleSendAdminNotification } = await import("./send-admin-notification.js").catch(() => ({
      handleSendAdminNotification: null as any,
    }));
    if (typeof handleSendAdminNotification === "function") {
      const fakeReq = { method: "POST" };
      const fakeRes = { statusCode: 200, setHeader() {}, end() {} };
      await handleSendAdminNotification(fakeReq, fakeRes, payload);
      return;
    }
  } catch (e: any) {
    console.warn("[manageOffboarding] admin notification failed:", e?.message || e);
  }
}

export async function handleManageOffboarding(req: any, res: any, body: any = {}) {
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });

  const action = asString(body?.action);
  const adminActions = new Set(["approve_termination", "reject_termination", "force_terminate"]);
  const gate = adminActions.has(action) ? await requireAdmin(req) : await requireSession(req);
  if ("error" in gate && gate.error) return json(res, gate.error, { error: gate.message });
  const user = (gate as any).user || {};
  const actorEmail = asString(user.email) || "system";

  const hints = {
    listing_url: body?.listing_url,
    vrm_url: body?.vrm_url,
    url: body?.url,
    property_name: body?.property_name,
    partner_name: body?.partner_name,
  };

  try {
    switch (action) {
      case "take_offline": {
        const propertyId = asString(body?.propertyId);
        if (!propertyId) return json(res, 400, { error: "propertyId required" });
        const prop = await loadProperty(propertyId, hints);
        if (!prop) return json(res, 400, { error: `Property not found (id=${propertyId}).` });
        const now = new Date().toISOString();
        const updated = await patchProperty(prop.id, {
          offboarding_status: "temporary_offline",
          offboarding_reason: asString(body?.reason) || "",
          offboarding_initiated_by: actorEmail,
          offboarding_initiated_at: now,
          offboarding_approved_by: null,
          offboarding_approved_at: null,
          termination_date: null,
          status: "inactive",
          active: false,
          portal_visible: false,
        });
        await writeAudit({
          actor_email: actorEmail,
          actor_role: "partner",
          action: "property_taken_offline",
          entity_type: "Property",
          entity_id: prop.id,
          target_name: updated.property_name,
          partner_name: updated.partner_name,
          details: asString(body?.reason) || "Taken offline temporarily",
        });
        await notifyAdmin({
          eventType: "property_taken_offline",
          urgency: "warning",
          headline: `Property taken offline: ${updated.property_name}`,
          subheadline: `Partner: ${updated.partner_name || "Unknown"}`,
          contextBlock: asString(body?.reason) || "No reason provided.",
        });
        return json(res, 200, { ok: true, offboarding_status: "temporary_offline" });
      }

      case "bring_online": {
        const propertyId = asString(body?.propertyId);
        if (!propertyId) return json(res, 400, { error: "propertyId required" });
        const prop = await loadProperty(propertyId, hints);
        if (!prop) return json(res, 400, { error: `Property not found (id=${propertyId}).` });
        const updated = await patchProperty(prop.id, {
          offboarding_status: null,
          offboarding_reason: null,
          offboarding_initiated_by: null,
          offboarding_initiated_at: null,
          termination_date: null,
          status: "active",
          active: true,
          portal_visible: true,
        });
        await writeAudit({
          actor_email: actorEmail,
          actor_role: "partner",
          action: "property_brought_online",
          entity_type: "Property",
          entity_id: prop.id,
          target_name: updated.property_name,
          partner_name: updated.partner_name,
          details: "Brought back online from temporary offline",
        });
        return json(res, 200, { ok: true, offboarding_status: null });
      }

      case "schedule": {
        const propertyId = asString(body?.propertyId);
        const terminationDate = asString(body?.terminationDate);
        const reason = asString(body?.reason);
        if (!propertyId || !terminationDate) {
          return json(res, 400, { error: "propertyId and terminationDate required" });
        }
        if (!reason) return json(res, 400, { error: "reason required" });
        const today = new Date().toISOString().slice(0, 10);
        if (terminationDate <= today) {
          return json(res, 400, { error: "termination_date must be in the future" });
        }
        const prop = await loadProperty(propertyId, hints);
        if (!prop) return json(res, 400, { error: `Property not found (id=${propertyId}).` });
        const now = new Date().toISOString();
        const updated = await patchProperty(prop.id, {
          offboarding_status: "scheduled",
          termination_date: terminationDate,
          offboarding_reason: reason,
          offboarding_initiated_by: actorEmail,
          offboarding_initiated_at: now,
          offboarding_approved_by: null,
          offboarding_approved_at: null,
        });
        await writeAudit({
          actor_email: actorEmail,
          actor_role: "partner",
          action: "property_scheduled_offboard",
          entity_type: "Property",
          entity_id: prop.id,
          target_name: updated.property_name,
          partner_name: updated.partner_name,
          details: `Scheduled to offboard on ${terminationDate}. Reason: ${reason}`,
        });
        return json(res, 200, {
          ok: true,
          offboarding_status: "scheduled",
          termination_date: terminationDate,
        });
      }

      case "cancel_scheduled": {
        const propertyId = asString(body?.propertyId);
        if (!propertyId) return json(res, 400, { error: "propertyId required" });
        const prop = await loadProperty(propertyId, hints);
        if (!prop) return json(res, 400, { error: `Property not found (id=${propertyId}).` });
        const updated = await patchProperty(prop.id, {
          offboarding_status: null,
          termination_date: null,
          offboarding_reason: null,
          offboarding_initiated_by: null,
          offboarding_initiated_at: null,
        });
        await writeAudit({
          actor_email: actorEmail,
          actor_role: user.role === "admin" ? "admin" : "partner",
          action: "scheduled_offboard_cancelled",
          entity_type: "Property",
          entity_id: prop.id,
          target_name: updated.property_name,
          partner_name: updated.partner_name,
          details: "Scheduled offboarding cancelled",
        });
        return json(res, 200, { ok: true, offboarding_status: null });
      }

      case "force_terminate":
      case "approve_termination": {
        // approve_termination updates a PropertySubmission then terminates.
        if (action === "approve_termination") {
          const submissionId = asString(body?.submissionId);
          if (!submissionId) return json(res, 400, { error: "submissionId required" });
          const pool = getNeonPool();
          const { rows } = await pool.query(
            `SELECT id, data FROM base44.property_submission
             WHERE id = $1 OR data->>'id' = $1 LIMIT 1`,
            [submissionId]
          );
          const sub = rows[0]?.data || null;
          if (!sub) return json(res, 404, { error: "Submission not found" });
          if (sub.submission_type !== "termination_request") {
            return json(res, 400, { error: "Not a termination request" });
          }
          await pool.query(
            `UPDATE base44.property_submission
             SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb, updated_date = now()
             WHERE id = $1`,
            [
              rows[0].id,
              JSON.stringify({
                status: "approved",
                reviewed_by: actorEmail,
                approved_date: new Date().toISOString(),
                partner_facing_message: asString(body?.adminMessage) || "",
              }),
            ]
          );
          const propertyId = asString(sub.source_property_id);
          if (!propertyId) return json(res, 400, { error: "No source_property_id on submission" });
          const prop = await loadProperty(propertyId, {
            property_name: sub.property_name,
            partner_name: sub.partner_name,
            listing_url: sub.listing_url,
          });
          if (!prop) return json(res, 404, { error: "Property not found" });
          const now = new Date().toISOString();
          const updated = await patchProperty(prop.id, {
            offboarding_status: "terminated",
            status: "inactive",
            active: false,
            portal_visible: false,
            offboarding_reason: asString(sub.offboarding_reason || sub.notes_to_team) || "",
            offboarding_approved_by: actorEmail,
            offboarding_approved_at: now,
          });
          await writeAudit({
            actor_email: actorEmail,
            actor_role: "admin",
            action: "property_terminated",
            entity_type: "Property",
            entity_id: prop.id,
            target_name: updated.property_name,
            partner_name: updated.partner_name,
            details: asString(sub.offboarding_reason || sub.notes_to_team) || "Terminated by admin",
          });
          return json(res, 200, { ok: true, offboarding_status: "terminated" });
        }

        // force_terminate
        {
          const propertyId = asString(body?.propertyId);
          if (!propertyId) return json(res, 400, { error: "propertyId required" });
          const prop = await loadProperty(propertyId, hints);
          if (!prop) return json(res, 400, { error: `Property not found (id=${propertyId}).` });
          const now = new Date().toISOString();
          const updated = await patchProperty(prop.id, {
            offboarding_status: "terminated",
            status: "inactive",
            active: false,
            portal_visible: false,
            offboarding_reason: asString(body?.reason) || "",
            offboarding_approved_by: actorEmail,
            offboarding_approved_at: now,
          });
          await writeAudit({
            actor_email: actorEmail,
            actor_role: "admin",
            action: "property_force_terminated",
            entity_type: "Property",
            entity_id: prop.id,
            target_name: updated.property_name,
            partner_name: updated.partner_name,
            details: asString(body?.reason) || "Force terminated by admin",
          });
          return json(res, 200, { ok: true, offboarding_status: "terminated" });
        }
      }

      case "reject_termination": {
        const submissionId = asString(body?.submissionId);
        if (!submissionId) return json(res, 400, { error: "submissionId required" });
        const pool = getNeonPool();
        const { rowCount } = await pool.query(
          `UPDATE base44.property_submission
           SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb, updated_date = now()
           WHERE id = $1 OR data->>'id' = $1`,
          [
            submissionId,
            JSON.stringify({
              status: "rejected",
              reviewed_by: actorEmail,
              partner_facing_message: asString(body?.adminMessage) || "",
            }),
          ]
        );
        if (!rowCount) return json(res, 404, { error: "Submission not found" });
        return json(res, 200, { ok: true, status: "rejected" });
      }

      case "request_termination": {
        const propertyId = asString(body?.propertyId);
        const reason = asString(body?.reason);
        if (!propertyId || !reason) {
          return json(res, 400, { error: "propertyId and reason required" });
        }
        const prop = await loadProperty(propertyId, hints);
        const resolvedId = prop?.id || propertyId;
        const pool = getNeonPool();
        const submissionId = newId();
        const submission = {
          id: submissionId,
          partner_id: asString(body?.partnerId) || "",
          partner_name: asString(body?.partnerName) || prop?.data?.partner_name || "",
          partner_email: asString(body?.partnerEmail) || actorEmail,
          property_name: asString(body?.propertyName) || prop?.data?.property_name || "",
          listing_url: asString(body?.listingUrl) || prop?.data?.listing_url || "",
          submission_type: "termination_request",
          source_property_id: resolvedId,
          supabase_property_id: asString(body?.supabasePropertyId) || "",
          offboarding_reason: reason,
          notes_to_team: reason,
          status: "submitted",
          submitted_date: new Date().toISOString(),
          source: "portal_offboarding",
          created_date: new Date().toISOString(),
        };
        await pool.query(
          `INSERT INTO base44.property_submission (id, created_date, updated_date, data)
           VALUES ($1, now(), now(), $2::jsonb)`,
          [submissionId, JSON.stringify(submission)]
        );
        await writeAudit({
          actor_email: actorEmail,
          actor_role: "partner",
          action: "termination_requested",
          entity_type: "Property",
          entity_id: resolvedId,
          target_name: submission.property_name,
          partner_name: submission.partner_name,
          details: `Termination requested. Reason: ${reason}`,
        });
        return json(res, 200, { ok: true, submissionId, status: "submitted" });
      }

      default:
        return json(res, 400, { error: `Unsupported offboarding action: ${action || "(none)"}` });
    }
  } catch (e: any) {
    console.error("[manageOffboarding]", action, e);
    return json(res, 500, { error: e?.message || "Offboarding failed" });
  }
}

/** Daily automation: terminate properties whose scheduled date has arrived. */
export async function handleProcessScheduledOffboardings(req: any, res: any, _body: any = {}) {
  if (req.method !== "POST" && req.method !== "GET") {
    return json(res, 405, { error: "Method not allowed" });
  }

  const pool = getNeonPool();
  const today = new Date().toISOString().slice(0, 10);
  const { rows } = await pool.query(
    `SELECT id, data FROM base44.property
     WHERE data->>'offboarding_status' = 'scheduled'`
  );

  const due = rows.filter((row) => {
    const data = row.data && typeof row.data === "object" ? row.data : {};
    const date = asString(data.termination_date);
    return date && date <= today;
  });

  if (!due.length) {
    return json(res, 200, { ok: true, processed: 0, message: "No scheduled offboardings due today." });
  }

  const errors: Array<{ propertyId: string; propertyName?: string; error: string }> = [];
  let processed = 0;

  for (const row of due) {
    const data = row.data && typeof row.data === "object" ? row.data : {};
    try {
      const now = new Date().toISOString();
      await patchProperty(row.id, {
        offboarding_status: "terminated",
        status: "inactive",
        active: false,
        portal_visible: false,
        offboarding_reason:
          asString(data.offboarding_reason) || "Scheduled termination processed automatically",
        offboarding_approved_by: "system",
        offboarding_approved_at: now,
      });

      // Cancel active licenses for this property.
      const { rows: licenses } = await pool.query(
        `SELECT id, data FROM base44.license_record
         WHERE data->>'property_id' = $1`,
        [row.id]
      );
      for (const lic of licenses) {
        const licData = lic.data && typeof lic.data === "object" ? lic.data : {};
        const status = asString(licData.license_status).toLowerCase();
        if (status === "cancelled" || status === "expired") continue;
        await pool.query(
          `UPDATE base44.license_record
           SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb, updated_date = now()
           WHERE id = $1`,
          [
            lic.id,
            JSON.stringify({
              license_status: "cancelled",
              notes:
                asString(licData.notes) +
                `\nAuto-cancelled due to property termination on ${now}.`,
            }),
          ]
        );
      }

      await writeAudit({
        actor_email: "system",
        actor_role: "system",
        action: "property_auto_terminated",
        entity_type: "Property",
        entity_id: row.id,
        target_name: data.property_name,
        partner_name: data.partner_name,
        details: `Scheduled termination processed for ${today}`,
      });
      processed += 1;
    } catch (e: any) {
      errors.push({
        propertyId: row.id,
        propertyName: data.property_name,
        error: e?.message || String(e),
      });
      console.error(
        `[processScheduledOffboardings] failed for ${data.property_name || row.id}:`,
        e?.message || e
      );
    }
  }

  if (processed > 0) {
    await writeAudit({
      actor_email: "system",
      actor_role: "system",
      action: "scheduled_offboarding_batch_processed",
      entity_type: "Property",
      details: `Processed ${processed} scheduled termination(s) on ${today}. ${errors.length} error(s).`,
    });
  }

  return json(res, 200, { ok: true, processed, errors, checked: due.length });
}
