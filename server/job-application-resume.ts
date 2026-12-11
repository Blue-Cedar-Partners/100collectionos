import { fromNodeHeaders } from "better-auth/node";
import { auth } from "./auth.js";
import { getNeonPool, json } from "./neon-db.js";

/**
 * Streams a résumé stored in public.job_application_files.
 * Admins see every file; partner users only see applications to their own postings.
 */
export async function handleJobApplicationResume(req: any, res: any) {
  if (req.method !== "GET") return json(res, 405, { error: "Method not allowed" });

  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!session?.user) return json(res, 401, { error: "Sign in required" });

  const id = new URL(req.url || "", "http://localhost").searchParams.get("id") || "";
  if (!id) return json(res, 400, { error: "id is required" });

  const pool = getNeonPool();
  const { rows } = await pool.query(
    `SELECT f.file_name, f.content_type, f.bytes, j.data->>'partner_name' AS partner_name
     FROM public.job_application_files f
     JOIN supabase.job_applications j ON j.id = f.application_id
     WHERE f.application_id = $1
     LIMIT 1`,
    [id]
  );
  const file = rows[0];
  if (!file) return json(res, 404, { error: "Résumé not found" });

  const email = String(session.user.email || "").trim().toLowerCase();
  const { rows: portalUsers } = await pool.query(
    `SELECT id, data->>'role' AS role FROM base44."user" WHERE lower(data->>'email') = $1 LIMIT 1`,
    [email]
  );
  const portalUser = portalUsers[0];
  const role = String((session.user as { role?: string }).role || portalUser?.role || "");
  let allowed = role === "admin" || role === "super_admin" || portalUser?.role === "admin";

  if (!allowed && file.partner_name) {
    const userIds = [session.user.id, portalUser?.id].filter(Boolean).map(String);
    const { rows: partners } = await pool.query(
      `SELECT 1 FROM base44.partner
       WHERE lower(trim(data->>'partner_name')) = lower(trim($1))
         AND (data->>'portal_user_id' = ANY($2::text[])
              OR EXISTS (
                SELECT 1 FROM jsonb_array_elements_text(
                  CASE WHEN jsonb_typeof(data->'portal_user_ids') = 'array' THEN data->'portal_user_ids' ELSE '[]'::jsonb END
                ) uid WHERE uid = ANY($2::text[])
              ))
       LIMIT 1`,
      [file.partner_name, userIds]
    );
    allowed = partners.length > 0;
  }
  if (!allowed) return json(res, 403, { error: "Not allowed to view this résumé" });

  const fileName = String(file.file_name || "resume").replace(/["\r\n]/g, "");
  res.statusCode = 200;
  res.setHeader("Content-Type", file.content_type || "application/octet-stream");
  res.setHeader("Content-Disposition", `inline; filename="${fileName}"`);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(file.bytes);
}
