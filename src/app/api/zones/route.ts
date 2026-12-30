import { SITE_FILES, siteDataResponse } from "@/lib/site-data";

export const dynamic = "force-dynamic";

// 重劃區/生活圈邊界 + 屋齡帶中位單價
export const GET = (req: Request) => siteDataResponse(SITE_FILES.zones, req);
