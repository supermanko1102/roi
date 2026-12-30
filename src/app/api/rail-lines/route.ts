import { SITE_FILES, siteDataResponse } from "@/lib/site-data";

export const dynamic = "force-dynamic";

// 軌道路線幾何(data/rail-lines.geojson)
export const GET = (req: Request) => siteDataResponse(SITE_FILES.railLines, req);
