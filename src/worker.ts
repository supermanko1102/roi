// Cloudflare Workers 的入口。
// API 只是把 R2 的檔案送出去,直接在這裡回,不必載入整套 Next.js(省下八成以上的運算時間);
// 其餘交給 OpenNext 產生的 Next.js 伺服器。
// @ts-ignore 由 pnpm cf:build 產生
import next from "../.open-next/worker.js";
import { GET as districts } from "./app/api/districts/route";
import { GET as health } from "./app/api/health/data/route";
import { GET as islands } from "./app/api/islands/route";
import { GET as places } from "./app/api/places/route";
import { GET as points } from "./app/api/points/route";
import { GET as projectDetail } from "./app/api/project-detail/route";
import { GET as projectIndex } from "./app/api/project-index/route";
import { GET as railLines } from "./app/api/rail-lines/route";
import { GET as stations } from "./app/api/stations/route";
import { GET as zones } from "./app/api/zones/route";
import { movedTo, moveTo } from "./lib/project-url";
import { useBucket, type Bucket } from "./lib/site-data";

const API: Record<string, (req: Request) => Promise<Response>> = {
  "/api/districts": districts, "/api/health/data": health, "/api/islands": islands, "/api/places": places, "/api/points": points, "/api/project-detail": projectDetail,
  "/api/project-index": projectIndex, "/api/rail-lines": railLines, "/api/stations": stations, "/api/zones": zones,
};
// 建案頁與 sitemap 要花運算時間產生,而資料一天最多更新一次:讓機房留著用
const PAGE_CACHE = "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400";

const worker = {
  async fetch(req: Request, env: { SITE_DATA: Bucket; SITE_HOST: string }, ctx: unknown): Promise<Response> {
    const { pathname } = new URL(req.url), api = req.method === "GET" ? API[pathname] : undefined;
    if (api) { useBucket(env.SITE_DATA); return api(req); }
    // cf-visitor 只有真的 Cloudflare 才有:本機 wrangler dev 也是 http,不能轉去正式網站
    const moved = movedTo(req.url, env.SITE_HOST, req.headers.get("cf-visitor")?.includes('"http"'));
    if (moved) return moveTo(moved);
    const res: Response = await next.fetch(req, env, ctx);
    const headers = new Headers(res.headers);
    headers.append("Vary", "Host, CF-Visitor");   // 快取依網域與 http/https 分開存,舊網址才不會拿到新網址留下的頁面而不轉址
    if (req.method === "GET" && res.status === 200 && (pathname.startsWith("/project/") || pathname === "/sitemap.xml")) headers.set("Cache-Control", PAGE_CACHE);
    return new Response(res.body, { status: res.status, headers });
  },
};
export default worker;
