import { SITE_FILES, siteDataResponse } from "@/lib/site-data";

export const dynamic = "force-dynamic";

// 區界 GeoJSON + 屋齡帶中位單價
export const GET = (req: Request) => siteDataResponse(SITE_FILES.districts, req);
