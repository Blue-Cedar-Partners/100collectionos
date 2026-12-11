import { getNeonPool, json } from "./neon-db.js";

function destRecord(row: any) {
  const data = row?.data && typeof row.data === "object" ? row.data : {};
  return { ...data, id: row.id };
}

async function loadDestination(destinationId: string, bodyData?: Record<string, any> | null) {
  const pool = getNeonPool();
  const { rows } = await pool.query(
    `SELECT id, data FROM base44.destination WHERE id = $1 OR data->>'id' = $1 LIMIT 1`,
    [destinationId]
  );
  const stored = rows[0] ? destRecord(rows[0]) : null;
  if (!stored && !bodyData?.name) return null;
  return { ...(stored || {}), ...(bodyData || {}), id: stored?.id || bodyData?.id || destinationId };
}

export async function handleSyncDestinationToSupabase(req: any, res: any, body: any = {}) {
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });

  const action = body?.action || "sync";
  const destinationId = body?.destinationId || body?.event?.entity_id || body?.data?.id;

  if (action === "sync") {
    if (!destinationId) return json(res, 400, { error: "destinationId required" });
    const dest = await loadDestination(String(destinationId), body?.data || null);
    if (!dest?.name) return json(res, 404, { error: "Destination not found" });
    // Neon cms.destinations is SoT for public destination pages.
    try {
      const { syncDestinationRecordToCms } = await import("./sync-destination-to-cms.js");
      await syncDestinationRecordToCms(dest, { base44Id: dest.id });
    } catch (e: any) {
      console.warn("[syncDestinationToSupabase] cms sync failed:", e?.message || e);
    }
    return json(res, 200, { id: dest.id, name: dest.name, action: "synced" });
  }

  if (action === "backfill") {
    const pool = getNeonPool();
    const { rows } = await pool.query(
      `SELECT id, data FROM base44.destination ORDER BY created_date DESC NULLS LAST LIMIT 500`
    );
    const results: any[] = [];
    const errors: any[] = [];
    const { syncDestinationRecordToCms } = await import("./sync-destination-to-cms.js");
    for (const row of rows) {
      const dest = destRecord(row);
      try {
        await syncDestinationRecordToCms(dest, { base44Id: dest.id });
        results.push({ id: dest.id, name: dest.name, action: "synced" });
      } catch (e: any) {
        errors.push({ id: dest.id, name: dest.name, error: e?.message || String(e) });
      }
    }
    return json(res, 200, { total: rows.length, synced: results.length, results, errors });
  }

  return json(res, 400, { error: "Unknown action" });
}
