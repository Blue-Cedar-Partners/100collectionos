import { getNeonPool, json } from "./neon-db.js";
import { requireAdmin } from "./require-session.js";

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

async function requestStatus(url: string, method: "HEAD" | "GET") {
  const res = await fetch(url, {
    method,
    redirect: "follow",
    signal: AbortSignal.timeout(method === "HEAD" ? 7000 : 8000),
    headers: {
      "User-Agent": BROWSER_UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
  });
  if (method === "GET") await res.body?.cancel().catch(() => {});
  return { status: res.status, finalUrl: res.url || url };
}

export async function probeVrmUrl(url: string) {
  try {
    const head = await requestStatus(url, "HEAD");
    if (head.status !== 404 && head.status !== 405 && head.status !== 403 && head.status < 400) {
      return { status: head.status, finalUrl: head.finalUrl, error: null as string | null };
    }
    try {
      const get = await requestStatus(url, "GET");
      return { status: get.status, finalUrl: get.finalUrl, error: null as string | null };
    } catch (error: any) {
      if (head.status === 404) return { status: 404, finalUrl: head.finalUrl, error: null };
      return { status: head.status, finalUrl: head.finalUrl, error: error?.message || "Request failed" };
    }
  } catch (error: any) {
    try {
      const get = await requestStatus(url, "GET");
      return { status: get.status, finalUrl: get.finalUrl, error: null as string | null };
    } catch (getError: any) {
      return {
        status: null,
        finalUrl: url,
        error: getError?.message || error?.message || "Request failed",
      };
    }
  }
}

async function mapPool<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>) {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next++;
      out[index] = await worker(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return out;
}

export async function handleCheckPropertyLinks(req: any, res: any, body: any) {
  const gate = await requireAdmin(req);
  if ("error" in gate && gate.error) return json(res, gate.error, { error: gate.message });

  const pool = getNeonPool();
  const ids = (Array.isArray(body?.ids) ? body.ids : [])
    .map((id: unknown) => String(id || "").trim())
    .filter(Boolean)
    .slice(0, 20);

  // Optional: check every active property with an http(s) listing URL in pages.
  const checkAllActive = body?.all_active === true;
  let rows: Array<{ id: string; name: string; vrm_url: string }> = [];

  if (checkAllActive) {
    const offset = Math.max(0, Number(body?.offset) || 0);
    const limit = Math.min(20, Math.max(1, Number(body?.limit) || 12));
    const result = await pool.query(
      `SELECT id, name, COALESCE(NULLIF(vrm_url, ''), NULLIF(url, '')) AS vrm_url
       FROM supabase.propertiesbase44
       WHERE (coalesce(status, '') = 'active' OR active IS TRUE)
         AND COALESCE(NULLIF(vrm_url, ''), NULLIF(url, '')) ~* '^https?://'
       ORDER BY id
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    rows = result.rows;
  } else {
    if (!ids.length) {
      return json(res, 200, { ok: true, checked: 0, remaining: 0, total: 0, results: [] });
    }
    const result = await pool.query(
      `SELECT id, name, COALESCE(NULLIF(vrm_url, ''), NULLIF(url, '')) AS vrm_url
       FROM supabase.propertiesbase44
       WHERE id = ANY($1::text[])
         AND COALESCE(NULLIF(vrm_url, ''), NULLIF(url, '')) ~* '^https?://'`,
      [ids]
    );
    rows = result.rows;
  }

  const checkedAt = new Date().toISOString();
  const results = await mapPool(rows, 4, async (row) => {
    const probe = await probeVrmUrl(String(row.vrm_url));
    const status = probe.status == null ? "error" : String(probe.status);
    // Available = page responds with success (not 404 / error).
    const ok =
      probe.status != null &&
      probe.status >= 200 &&
      probe.status < 400 &&
      probe.status !== 404;
    await pool.query(
      `UPDATE supabase.propertiesbase44
       SET last_page_check_status = $2,
           last_page_check_ok = $3,
           last_page_check_at = $4,
           last_page_check_error = $5,
           last_page_check_final_url = $6
       WHERE id = $1`,
      [row.id, status, ok ? "true" : "false", checkedAt, probe.error, probe.finalUrl]
    );
    // Mirror link-check metadata onto Neon cms.properties SoT.
    await pool.query(
      `UPDATE cms.properties
       SET last_page_check_status = $2,
           last_page_check_ok = $3,
           last_page_check_at = $4,
           last_page_check_error = $5,
           last_page_check_final_url = $6,
           updated_at = NOW()
       WHERE id = $1
          OR id = 'supabase:' || $1
          OR supabase_property_id = $1
          OR row_id::text = $1`,
      [String(row.id), status, ok, checkedAt, probe.error, probe.finalUrl]
    );
    return {
      id: String(row.id),
      name: row.name,
      vrm_url: row.vrm_url,
      status,
      ok,
      available: ok,
      is_404: status === "404",
      checked_at: checkedAt,
      final_url: probe.finalUrl,
      error: probe.error,
    };
  });

  return json(res, 200, {
    ok: true,
    checked: results.length,
    remaining: 0,
    total: results.length,
    results,
  });
}
