import { SITE_FILES, siteDataResponse } from "@/lib/site-data";

export const dynamic = "force-dynamic";

// 搜尋用:全台每個縣市、行政區、生活圈的名稱與一坪行情
export const GET = (req: Request) => siteDataResponse(SITE_FILES.places, req);
