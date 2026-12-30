"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { cityByName } from "@/lib/cities";
import { buildBlocks, onLand, type Block } from "@/lib/island-blocks";
import { BUDGET, PING, type IslandProject, type IslandsPayload } from "@/lib/island-core";
import { toXY, type IslandGeo } from "@/lib/island-geo";
import { TIER } from "@/lib/island-terrain";
import { projectPath } from "@/lib/project-url";
import IslandMap from "./LazyIslandMap";

/** 建案頁的主視覺:這個案所在的那座島,自己那棟標成黃色,鄰居可以點 */
export default function IslandStage({ city, district, name, lng, lat, price }: {
  city: string; district: string; name: string; lng: number; lat: number; price: number | null;
}) {
  const router = useRouter();
  const [geo, setGeo] = useState<IslandGeo | null>(null);
  const [data, setData] = useState<IslandsPayload | null>(null);
  useEffect(() => {
    const get = (url: string) => fetch(url).then((r) => { if (!r.ok) throw new Error(url); return r.json(); });
    const map = cityByName(city)?.map;
    if (map) Promise.all([get(`/geo/${map}.json`), get(`/api/islands?map=${map}`)]).then(([g, d]) => { setGeo(g); setData(d); }).catch(() => { /* 沒有島圖,頁面照樣可讀 */ });
  }, [city]);

  const scene = useMemo(() => {
    if (!geo || !data) return null;
    const mine = (p: IslandProject) => p.city === city && p.district === district && p.name === name;
    let all = data;
    // 近一年成交太少的案不在島圖資料裡:自己的頁面還是要看得到自己
    if (!data.projects.some(mine) && price != null) {
      const at = toXY(lng, lat), index = data.projects.length;
      const home = geo.zones.find((z) => onLand(at, z.rings))?.key;
      const join = (list: IslandsPayload["zones"], key: string) => list.some((a) => a.key === key)
        ? list.map((a) => (a.key === key ? { ...a, projects: [...a.projects, index] } : a)) : [...list, { key, price: null, deals: 0, projects: [index] }];
      all = {
        ...data, projects: [...data.projects, { name, city, district, price: +price.toFixed(1), deals: 0, at }],
        zones: home ? join(data.zones, home) : data.zones, districts: join(data.districts, `${city}|${district}`),
      };
    }
    for (const level of ["zone", "district"] as const) {
      const blocks = buildBlocks(geo, all, level), home = blocks.find((b) => b.projects.some(mine));
      if (home) return { blocks, home };
    }
    return null;
  }, [geo, data, city, district, name, lng, lat, price]);
  const [island, setIsland] = useState<Block | null>(null);
  const shown = island ?? scene?.home ?? null;
  // 這一頁不比預算:給到最寬,島面與屋頂都用正常顏色
  const input = useMemo(() => ({
    budget: BUDGET.max, ping: PING.min, height: "price" as const, selected: shown?.key ?? null, marked: { city, district, name },
  }), [shown?.key, city, district, name]);

  if (!geo || !scene || !shown) return null;
  return (
    <>
      <IslandMap geo={geo} blocks={scene.blocks} input={input} still
        label={`${name}在${shown.name}這座島上，島上另有 ${shown.projects.length - 1} 個建案。`}
        onArea={(key) => setIsland(scene.blocks.find((b) => b.key === key) ?? null)}
        onProject={(p) => { if (p.name !== name) router.push(projectPath(p.city, p.district, p.name)); }} />
      <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 w-24 bg-gradient-to-r from-deep to-transparent max-nav:hidden" />
      <p className="pointer-events-none absolute bottom-3 right-4 rounded bg-white px-2.5 py-1 text-[13px] font-bold text-ink">{shown.name}・{shown.price == null ? "近一年成交太少，地形不分高低" : `每高一階，一坪貴 ${TIER} 萬`}</p>
    </>
  );
}
