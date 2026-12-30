import { SITE_FILES, readSiteData } from "@/lib/site-data";

export const dynamic = "force-dynamic";

const STALE_MS = 15 * 24 * 60 * 60 * 1000;

// 最近一次成功的資料更新;超過 15 天沒更新回 503
export async function GET() {
  const run = await readSiteData<{ completed_at: string | null }>(SITE_FILES.health);
  if (!run) return Response.json({ status: "unavailable" }, { status: 503 });
  const stale = Date.now() - (run.completed_at ? Date.parse(run.completed_at) : 0) > STALE_MS;
  return Response.json({ status: stale ? "stale" : "ok", ...run }, { status: stale ? 503 : 200, headers: { "Cache-Control": "public, max-age=60" } });
}
