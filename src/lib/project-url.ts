import { PROJECT_ZOOM } from "@/lib/map-const";

// 站內網址:/ 是島圖,放大就是街道(網址帶 lng/lat/z)。
// 建案獨立頁的網址:/project/城市/行政區/建案名。
// 用自然鍵而不是流水號——projects 會被 ETL 重建,名稱才是穩定的身分;
// 建案名可能含「/」(同案雙名),所以名稱段是 catch-all,逐段編碼。
const enc = encodeURIComponent;

export function projectPath(city: string, district: string, name: string): string {
  return `/project/${enc(city)}/${enc(district)}/${name.split("/").map(enc).join("/")}`;
}

/** 島圖放大到這個建案的街道,並打開它的詳情 */
export function projectMapPath(city: string, district: string, name: string, lng?: number | null, lat?: number | null): string {
  const q = new URLSearchParams({ proj: `${city}|${district}|${name}` });
  if (lng != null && lat != null) { q.set("lng", lng.toFixed(5)); q.set("lat", lat.toFixed(5)); q.set("z", PROJECT_ZOOM.toFixed(2)); }
  return `/?${q.toString()}`;
}

/** 從舊網址(workers.dev)、www 或沒加密的 http 進來時,該轉去的新網址;不必轉就回 null。API 不轉:還開著舊頁面的人才不會讀不到資料 */
export function movedTo(requested: string, host: string, insecure = false): string | null {
  const url = new URL(requested);
  const old = url.hostname.endsWith(".workers.dev") || url.hostname === `www.${host}` || (insecure && url.hostname === host);
  if (!old || url.pathname.startsWith("/api/")) return null;
  return `https://${host}${url.pathname}${url.search}`;
}

/** 轉址的回應。Cloudflare 的快取只認路徑、不認網域:轉址一旦被留下來,新網址的人也會拿到,變成一直轉給自己 */
export const moveTo = (address: string) => new Response(null, { status: 301, headers: { Location: address, "Cache-Control": "no-store" } });

/** 對外的絕對網址基底(canonical / sitemap 用) */
export function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
}
