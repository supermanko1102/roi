import { SITE_FILES, siteDataResponse } from "@/lib/site-data";

export const dynamic = "force-dynamic";

// 首頁島圖:生活圈與行政區近一年的一坪行情+島上建案
export const GET = (req: Request) => siteDataResponse(SITE_FILES.islands, req);
