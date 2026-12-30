import type { MetadataRoute } from "next";
import { CITY_NAMES } from "@/lib/cities";
import type { ProjectIndexEntry } from "@/lib/map-types";
import { projectPath, siteUrl } from "@/lib/project-url";
import { SITE_FILES, readSiteData } from "@/lib/site-data";

export const dynamic = "force-dynamic";

// 只收成交滿 3 筆的建案:一兩筆的案內容太薄(多為透天單戶編號),不值得被索引
const MIN_DEALS = 3;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = siteUrl(), all = await readSiteData<ProjectIndexEntry[]>(SITE_FILES.projectIndex) ?? [];
  return [
    { url: `${base}/`, changeFrequency: "daily", priority: 1 },
    ...all
      .filter((p) => (p.deal_count ?? 0) >= MIN_DEALS && CITY_NAMES.includes(p.city) && !/[?�]/.test(p.name))
      .sort((a, b) => (b.deal_count ?? 0) - (a.deal_count ?? 0))
      .map((p) => ({ url: `${base}${projectPath(p.city, p.district, p.name)}`, changeFrequency: "weekly" as const, priority: 0.6 })),
  ];
}
