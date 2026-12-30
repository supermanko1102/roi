import { SITE_FILES, siteDataResponse } from "@/lib/site-data";

export const dynamic = "force-dynamic";

// 全量建案搜尋索引:含尚無座標的案(geo=false),搜尋命中時只開詳情、不飛地圖
export const GET = (req: Request) => siteDataResponse(SITE_FILES.projectIndex, req);
