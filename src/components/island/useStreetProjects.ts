import { useCallback, useEffect, useMemo, useState } from "react";
import { summaryFromFeature } from "@/components/product-kit";
import { refKey, type ProjectRef, type Stop, type View } from "@/lib/island-blocks";
import type { IslandProject } from "@/lib/island-core";
import { toXY } from "@/lib/island-geo";
import { LINE_COLOR } from "@/lib/map-colors";
import { enrichNearestTransport, filterPoints, sortSummaries, townHouses, withRecentPrices, type StreetFilters } from "@/lib/map-view";
import type { PresaleFC, StationFC, TransportStop } from "@/lib/map-types";

const fetchJson = <T,>(url: string): Promise<T> => fetch(url).then((r) => { if (!r.ok) throw new Error(`${url} ${r.status}`); return r.json(); });

/** 放大到街道後用的資料:每個有座標的建案(約 3 千個)與車站,一次載入,篩選、排序、名牌都在瀏覽器算 */
export function useStreetProjects(o: { on: boolean; filters: StreetFilters; recent: IslandProject[] | undefined; view: View | null; scoped: boolean; marked: ProjectRef | null }) {
  const { on, filters, recent, view, scoped, marked } = o, { rooms } = filters;
  const [points, setPoints] = useState<{ rooms: string; data: PresaleFC } | null>(null);
  const [stations, setStations] = useState<StationFC | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  // 換房型=價格、總價、筆數整個換一套口徑,所以重抓
  useEffect(() => {
    if (!on) return;
    let stale = false;
    setFailed(false);
    fetchJson<PresaleFC>(`/api/points?kind=presale${rooms === "all" ? "" : `&rooms=${rooms}`}`)
      .then((data) => { if (!stale) setPoints({ rooms, data }); }).catch(() => { if (!stale) setFailed(true); });
    return () => { stale = true; };
  }, [on, rooms, attempt]);
  useEffect(() => { if (on) fetchJson<StationFC>("/api/stations").then(setStations).catch(() => { /* 沒有車站資料,其他照常 */ }); }, [on, attempt]);

  const transport = useMemo<TransportStop[]>(() => (stations?.features ?? []).map((f) => ({
    name: f.properties.name, line: f.properties.line, status: f.properties.status, kind: f.properties.kind ?? "station",
    lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1],
  })), [stations]);
  const stops = useMemo<Stop[]>(() => transport.map((t) => {
    const road = t.kind === "interchange";
    return { name: t.name, at: toXY(t.lng, t.lat), color: road ? "#37474f" : LINE_COLOR[t.line] ?? "#51626e", open: road || t.status !== "construction", road };
  }), [transport]);

  const all = useMemo(() => {
    if (!points) return null;
    const priced = points.rooms === "all" ? withRecentPrices(points.data, recent ?? []) : points.data;
    return enrichNearestTransport(priced, transport.filter((t) => t.kind === "station"), transport.filter((t) => t.kind === "interchange"));
  }, [points, recent, transport]);
  const byKey = useMemo(() => new Map((all?.features ?? []).map((f) => [`${f.properties.city}|${f.properties.district}|${f.properties.name}`, f])), [all]);
  const shown = useMemo(() => filterPoints(all, filters), [all, filters]);

  // 打開中的建案就算不符合篩選也要留在圖上,不然會指著空地
  const markedKey = marked && refKey(marked);
  const town = useMemo(() => {
    if (!shown) return [];
    const extra = markedKey ? byKey.get(markedKey) : undefined;
    return townHouses(extra && !shown.features.includes(extra) ? { ...shown, features: [...shown.features, extra] } : shown, filters);
  }, [shown, filters, markedKey, byKey]);

  const summaries = useMemo(() => (shown?.features ?? []).filter((f) => f.properties.name).map(summaryFromFeature), [shown]);
  const list = useMemo(() => {
    const b = scoped ? view?.bounds : null;
    return sortSummaries(b ? summaries.filter((p) => p.lng >= b[0] && p.lng <= b[2] && p.lat >= b[1] && p.lat <= b[3]) : summaries, filters.sort);
  }, [summaries, scoped, view, filters.sort]);

  return { town, stops, list, total: summaries.length, byKey, loading: points == null && !failed, failed, retry };
}
