"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, Minus, Plus, Search } from "lucide-react";
import { Brand } from "@/components/brand";
import FilterBar from "@/components/FilterBar";
import { ComparePanel, ProjectList, summaryFromFeature, type ProjectSummary } from "@/components/product-kit";
import ProjectDrawer from "@/components/ProjectDrawer";
import SearchBox from "@/components/SearchBox";
import { CITIES, MAPS, TAIWAN, cityByName, cityDisplay, isMapKey, placeName, type AnyMap, type MapKey } from "@/lib/cities";
import { INITIAL_STATE, readIslandState, writeIslandState, type IslandState, type IslandsPayload, type Place } from "@/lib/island-core";
import { toXY, type IslandGeo, type XY } from "@/lib/island-geo";
import { buildBlocks, farBlocks, refKey, type Block, type ProjectRef, type SceneInput, type View } from "@/lib/island-blocks";
import { splitHousehold } from "@/lib/household-names";
import { PROJECT_ZOOM, STREET_ZOOM } from "@/lib/map-const";
import type { ProjectIndexEntry, SearchSuggestion } from "@/lib/map-types";
import { NO_FILTERS, countFilters, readStreetFilters, writeStreetFilters, type StreetFilters } from "@/lib/map-view";
import { AreaPanel, PANEL_WIDTH, Panel, PlacesPanel, SHEET_RATIO, wan } from "./HomePanels";
import type { IslandMapHandle } from "./IslandMap";
import IslandMap from "./LazyIslandMap";
import { useStreetProjects } from "./useStreetProjects";

const COMPARE_MAX = 3, SHORTLIST = "roi-shortlist";
/** 滑鼠在一個縣市上停多久才先蓋它的島:只是掃過去的不算(ms) */
const DWELL_MS = 100;
type Spot = { lng: number; lat: number; zoom: number };
type Scene = { map: AnyMap; geo: IslandGeo; data: IslandsPayload };
const mapOf = (city: string): MapKey => cityByName(city)?.map ?? "north";
/** 網址沒寫 m 的是擴到全台之前的連結:看它指著哪裡,什麼都沒指就從全台開始 */
function readMap(q: URLSearchParams, project: ProjectRef | null): AnyMap {
  const m = q.get("m"), at = q.get("at");
  if (isMapKey(m)) return m;
  if (project) return mapOf(project.city);
  if (at) return mapOf(at.split("|")[0]);
  return q.has("lng") || q.has("lv") ? "north" : TAIWAN;
}

/** 網址裡的位置與打開中的建案;沒帶位置就從整片海開始 */
function readSpot(q: URLSearchParams): Spot | null {
  const num = (key: string) => { const raw = q.get(key); return raw == null || raw.trim() === "" ? NaN : Number(raw); };
  const lng = num("lng"), lat = num("lat"), zoom = num("z");
  return Number.isFinite(lng) && Number.isFinite(lat) ? { lng, lat, zoom: Number.isFinite(zoom) ? zoom : PROJECT_ZOOM } : null;
}
/** ?proj=城市|區|建案名;多城市以前的舊網址只有 區|建案名,一律是桃園市 */
function readProject(q: URLSearchParams): ProjectRef | null {
  const parts = (q.get("proj") ?? "").split("|");
  if (parts.length < 2) return null;
  const [raw, district, ...name] = parts.length >= 3 ? parts : ["桃園市", ...parts];
  const city = CITIES.find((c) => c.name === raw || c.aliases.includes(raw))?.name ?? raw;   // 台北市 → 臺北市
  const full = name.join("|");
  return { city, district, name: splitHousehold(city, district, full)?.project ?? full };   // 以前一戶一個建案的舊連結,帶到合併後的
}

/** 面板會蓋住地圖多少 px;手機是從底下升起的半頁 */
function useCover(open: boolean) {
  const [size, setSize] = useState({ mobile: false, height: 0 });
  useEffect(() => {
    const read = () => setSize({ mobile: window.innerWidth < 720, height: window.innerHeight });
    read(); window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  return { right: open && !size.mobile ? PANEL_WIDTH : 0, bottom: open && size.mobile ? Math.round(size.height * SHEET_RATIO) : 0 };
}

const float = "rounded-xl border-0 bg-white text-ink shadow-[0_2px_10px_rgba(8,40,60,.22)]";
const round = `grid size-11 place-items-center ${float} hover:bg-foam`;

/** 首頁=一張滿版的島圖:全台灣每個縣市一座島,放大換成那一帶的行政區與生活圈,再放大是街道。
 *  平常只浮著標誌、搜尋、縮放和左下一塊牌子;清單與建案詳情都是點了才出來。
 *  沒有預設的動線:點哪座島就飛去哪,拖過去也會走進隔壁縣市 */
export default function IslandHome() {
  const map = useRef<IslandMapHandle>(null);
  const [region, setRegion] = useState<AnyMap>(TAIWAN);          // 想看的那一張
  const [scene, setScene] = useState<Scene | null>(null);        // 已經載好、畫面上的那一張
  const geo = scene?.geo ?? null, data = scene?.data ?? null, whole = scene?.map === TAIWAN;
  const [failed, setFailed] = useState(false);
  const [state, setState] = useState<IslandState>(INITIAL_STATE);
  const [ready, setReady] = useState(false);
  const [query, setQuery] = useState("");
  const [finding, setFinding] = useState(false);
  const [panel, setPanel] = useState<"places" | "list" | null>(null);
  // 放大到街道之後
  const [start, setStart] = useState<Spot | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [filters, setFilters] = useState<StreetFilters>(NO_FILTERS);
  const [project, setProject] = useState<ProjectRef | null>(null);
  const [scoped, setScoped] = useState(true);
  const [filtering, setFiltering] = useState(false);
  const [saved, setSaved] = useState<ProjectSummary[]>([]);
  const [comparing, setComparing] = useState(false);
  const [shared, setShared] = useState(false);
  const [index, setIndex] = useState<ProjectIndexEntry[] | null>(null);
  const [atlas, setAtlas] = useState<Place[] | null>(null);
  const near = view?.streets ?? false;
  const { level, area } = state;
  const patch = useCallback((p: Partial<IslandState>) => setState((s) => ({ ...s, ...p })), []);

  // 看過的地區留著,來回切換不必重載。全台那張很小,站在哪一帶都要用它畫旁邊的縣市
  const loaded = useRef(new Map<AnyMap, Promise<Scene>>());
  const [attempt, setAttempt] = useState(0);
  const [taiwan, setTaiwan] = useState<Scene | null>(null);
  const load = useCallback(() => setAttempt((n) => n + 1), []);
  const fetchScene = useCallback((map: AnyMap): Promise<Scene> => {
    const kept = loaded.current, known = kept.get(map);
    if (known) return known;
    const get = (url: string) => fetch(url).then((r) => { if (!r.ok) throw new Error(`${url} ${r.status}`); return r.json(); });
    const one = Promise.all([get(`/geo/${map}.json`), get(`/api/islands?map=${map}`)]).then(([g, d]): Scene => ({ map, geo: g, data: d }));
    kept.set(map, one);
    one.catch(() => kept.delete(map));
    return one;
  }, []);
  useEffect(() => {
    if (!ready) return;
    let stale = false;
    setFailed(false);
    const whole = fetchScene(TAIWAN).then((t) => { if (!stale) setTaiwan(t); }).catch(() => { /* 旁邊的縣市畫不出來,這一帶照常 */ });
    Promise.all([fetchScene(region), whole]).then(([one]) => { if (!stale) setScene(one); }).catch(() => { if (!stale) setFailed(true); });
    return () => { stale = true; };
  }, [ready, region, attempt, fetchScene]);
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const was = readProject(q);
    setState(readIslandState(q)); setFilters(readStreetFilters(q)); setStart(readSpot(q)); setProject(was); setRegion(readMap(q, was));
    try {
      const local = JSON.parse(localStorage.getItem(SHORTLIST) ?? "[]");
      // 多城市之前存的比較清單沒有 city → 一律視為桃園市並重算 key
      if (Array.isArray(local)) setSaved(local.slice(0, COMPARE_MAX).map((p) => (p.city ? p : { ...p, city: "桃園市", key: `桃園市|${p.district}|${p.name}` })));
    } catch { /* 忽略損壞的本機偏好 */ }
    setReady(true);
  }, []);
  // 畫面上的一切都寫回網址:重新整理、分享出去都回到同一個地方
  const spot = view ? (view.streets ? view : null) : start;
  useEffect(() => {
    if (!ready) return;
    const q = new URLSearchParams(writeIslandState(state));
    writeStreetFilters(filters, q);
    if (region !== TAIWAN) q.set("m", region);
    if (spot) { q.set("lng", spot.lng.toFixed(5)); q.set("lat", spot.lat.toFixed(5)); q.set("z", spot.zoom.toFixed(2)); }
    if (project) q.set("proj", refKey(project));
    history.replaceState(history.state, "", q.size ? `/?${q}` : "/");
  }, [ready, state, filters, spot, project, region]);
  useEffect(() => { if (ready) localStorage.setItem(SHORTLIST, JSON.stringify(saved)); }, [ready, saved]);

  // 看過的圖連島一起留著:回來時整張直接換上,不用重蓋
  const made = useRef(new Map<string, Block[]>());
  const blocksOf = useCallback((one: Scene, whole: Scene | null, by: IslandState["level"]) => {
    const { map } = one, at = map === TAIWAN ? "district" : by, key = `${map}|${at}|${whole ? 1 : 0}`, known = made.current.get(key);
    if (known) return known;
    const fresh = [...buildBlocks(one.geo, one.data, at), ...(whole && map !== TAIWAN ? farBlocks(whole.geo, whole.data, map) : [])];
    made.current.set(key, fresh);
    return fresh;
  }, []);
  const all = useMemo(() => (scene ? blocksOf(scene, taiwan, level) : []), [scene, taiwan, level, blocksOf]);
  const blocks = useMemo(() => all.filter((b) => !b.far), [all]);
  const input = useMemo<SceneInput>(() => ({ selected: area, marked: project }), [area, project]);
  const picked = blocks.find((b) => b.key === area) ?? null;
  const unit = whole ? "縣市" : level === "zone" ? "生活圈" : "行政區";
  const shown = blocks.length > 0, here = MAPS.find((m) => m.key === scene?.map)?.name;
  const street = useStreetProjects({ map: scene && scene.map !== TAIWAN ? scene.map : null, filters, view, scoped, marked: project });

  const ashore = useRef(false);
  const onView = useCallback((v: View) => {
    setView(v);
    if (v.into) { setRegion(v.into); return; }
    if (v.out) { setRegion(TAIWAN); setProject(null); setPanel(null); setState((s) => ({ ...s, area: null })); ashore.current = false; return; }
    setState((s) => (s.area === v.area ? s : { ...s, area: v.area }));
    // 從島上或街道一路縮回海上:剛才那個建案和清單已經不在眼前,一起收掉
    const on = v.streets || v.area != null;
    if (ashore.current && !on) { setProject(null); setPanel((p) => (p === "list" ? null : p)); }
    ashore.current = on;
  }, []);
  const places = useMemo(() => new Map((data?.projects ?? []).map((p) => [refKey(p), p.at])), [data]);
  const placeOf = useCallback((p: ProjectRef): XY | null => {
    const f = street.byKey.get(refKey(p));
    return f ? toXY(f.geometry.coordinates[0], f.geometry.coordinates[1]) : places.get(refKey(p)) ?? null;
  }, [street.byKey, places]);
  /** 飛到建案門口;登錄地址不夠完整、標不出位置的,只帶到它所在的行政區 */
  const flyTo = useCallback((p: ProjectRef) => {
    const at = placeOf(p);
    if (at) { map.current?.approach(at, PROJECT_ZOOM); return; }
    const pts = geo?.districts.find((d) => d.city === p.city && d.name === p.district)?.rings.flat();
    if (!pts?.length) return;
    const mid = (i: 0 | 1) => { const v = pts.map((q) => q[i]).sort((a, b) => a - b); return (v[0] + v[v.length - 1]) / 2; };
    map.current?.approach([mid(0), mid(1)], STREET_ZOOM + 0.2);
  }, [placeOf, geo]);
  /** 打開建案:島圖放大到它門口的街道,旁邊出現詳情 */
  const homing = useRef(true);   // 建案在別的地區,或只帶建案沒帶位置的網址:資料到齊後自己飛過去
  const openProject = useCallback((p: ProjectRef) => {
    setComparing(false); setProject({ city: p.city, district: p.district, name: p.name });
    if (mapOf(p.city) === scene?.map) { flyTo(p); return; }
    homing.current = true; setStart(null); setState((s) => ({ ...s, area: null })); setRegion(mapOf(p.city));
  }, [flyTo, scene]);
  useEffect(() => {
    if (!homing.current || !ready || !view || !scene || scene.map !== region || street.loading) return;
    homing.current = false;
    if (project && !start) flyTo(project);
  }, [ready, view, scene, region, street.loading, project, start, flyTo]);

  const enter = useCallback((city: string) => {
    setProject(null); setPanel(null); patch({ area: null });
    map.current?.frame(city);      // 先往那邊飛;那一帶的島蓋好了就在途中換上
    setRegion(mapOf(city));
  }, [patch]);
  /** 指著一個縣市:多半是要去。先抓資料,停住了就連島也先蓋起來 */
  const dwell = useRef(0);
  const hint = useCallback((key: string) => {
    window.clearTimeout(dwell.current);
    if (!cityByName(key)) return;
    const both = Promise.all([fetchScene(mapOf(key)), fetchScene(TAIWAN)]);
    both.catch(() => { /* 真的要去時會再試 */ });
    dwell.current = window.setTimeout(() => { both.then(([one, t]) => map.current?.prepare(one.geo, blocksOf(one, t, level)), () => {}); }, DWELL_MS);
  }, [fetchScene, blocksOf, level]);
  useEffect(() => () => window.clearTimeout(dwell.current), []);
  function backToSea() {
    setProject(null); setPanel(null);
    if (picked || near) { patch({ area: null }); setView((v) => v && { ...v, streets: false }); map.current?.leave(); }   // 一按就離開街道,不等鏡頭停下來
    else { map.current?.overview(true); setRegion(TAIWAN); }
  }
  function goArea(key: string) {
    if (cityByName(key)) { enter(key); return; }   // 縣市:全台圖上的,或站在一帶裡看到的遠景
    setProject(null); setPanel(null); patch({ area: key });
  }
  const closePanel = useCallback(() => (project ? setProject(null) : setPanel(null)), [project]);
  function toggleSaved(p: ProjectSummary) {
    if (saved.some((x) => x.key === p.key)) setSaved(saved.filter((x) => x.key !== p.key));
    else if (saved.length >= COMPARE_MAX) setComparing(true);
    else setSaved([...saved, p]);
  }
  async function share() {
    try { await navigator.clipboard.writeText(location.href); setShared(true); window.setTimeout(() => setShared(false), 1800); } catch { setShared(false); }
  }

  const suggestions = useMemo<SearchSuggestion[]>(() => {
    const needle = query.trim().toLocaleLowerCase("zh-Hant");
    if (!needle || !geo || !data) return [];
    const has = (s: string) => s.toLocaleLowerCase("zh-Hant").includes(needle);
    const areas = (kind: Place["kind"]) => (atlas ?? []).filter((a) => a.kind === kind && (has(a.name) || (kind === "city" && has(a.city))))
      .map((a): SearchSuggestion => ({ kind, key: a.key, label: a.name, sub: `${kind === "city" ? "" : `${cityDisplay(a.city)}・`}${a.price == null ? "成交太少" : `一坪 ${a.price} 萬`}` }));
    // 全量索引(含還沒定位的案)載好前,先用島上的建案
    const projects = (index ?? data.projects.map((p) => ({ ...p, unit_price: p.price, deal_count: p.deals, geo: true })))
      .filter((p) => has(p.name)).sort((a, b) => (b.deal_count ?? 0) - (a.deal_count ?? 0)).map((p): SearchSuggestion => {
        const price = p.unit_price;
        return { kind: "project", key: refKey(p), label: p.name, sub: `${placeName(p.city, p.district)}${price == null ? "" : `・一坪 ${(+price).toFixed(1)} 萬`}${p.geo ? "" : "・未定位"}` };
      });
    return [...areas("city"), ...areas("district").slice(0, 8), ...areas("zone").slice(0, 6), ...projects].slice(0, 16);
  }, [query, geo, data, index, atlas]);
  const searching = query.trim() !== "";
  useEffect(() => {
    if (!searching) return;
    const get = <T,>(url: string, set: (d: T) => void) => fetch(url).then((r) => (r.ok ? r.json() : null)).then((d) => { if (d) set(d); }).catch(() => { /* 先用島上的建案 */ });
    if (!atlas) get("/api/places", setAtlas);
    if (!index) get("/api/project-index", setIndex);
  }, [searching, index, atlas]);

  function pickSuggestion(s: SearchSuggestion) {
    setQuery(""); setFinding(false);
    if (s.kind === "project") {
      const [city, district, ...name] = s.key.split("|");
      openProject({ city, district, name: name.join("|") });
      return;
    }
    if (s.kind === "city") { enter(s.key); return; }
    setProject(null); setPanel(null); setRegion(mapOf(s.key.split("|")[0])); patch({ level: s.kind, area: s.key });
  }

  const open = project != null || panel != null, cover = useCover(open);
  const nearby = near ? street.list.length : picked?.projects.length ?? 0;
  const listed = near || nearby > 0;   // 有建案可看;島上一個都沒有的話,改看其他島
  const title = project ? project.name : picked ? picked.name : near ? `這附近有 ${street.list.length.toLocaleString()} 個建案`
    : `${here ?? "全台灣"}預售屋實價登錄`;

  const projectList = street.failed
    ? <p role="status" className="py-8 text-center text-[15px] text-ink-soft">建案資料暫時載不進來。
        <button type="button" onClick={street.retry} className="mx-auto mt-3 block h-11 rounded-lg border-0 bg-sun px-5 font-bold text-ink">再試一次</button></p>
    : <>
        <div className="mb-2 mt-4 flex gap-2">
          <button type="button" aria-expanded={filtering} onClick={() => setFiltering((v) => !v)}
            className="h-11 flex-1 rounded-lg border-0 bg-foam px-3 text-[15px] font-bold text-ink aria-expanded:bg-deep aria-expanded:text-white">篩選{countFilters(filters) ? ` ${countFilters(filters)}` : ""}</button>
          {saved.length > 0 && <button type="button" onClick={() => setComparing(true)} className="h-11 flex-1 rounded-lg border-0 bg-sun px-3 text-[15px] font-bold text-ink">比較 {saved.length}/{COMPARE_MAX}</button>}
          <button type="button" onClick={share} className="h-11 flex-1 rounded-lg border-0 bg-foam px-3 text-[15px] font-bold text-ink">{shared ? "已複製網址" : "分享"}</button>
        </div>
        {filtering && <div className="mb-3 grid justify-items-start gap-2">
          <FilterBar filters={filters} onChange={setFilters} />
        </div>}
        <ProjectList projects={street.list} total={street.total} loading={street.loading} sort={filters.sort} setSort={(sort) => setFilters((f) => ({ ...f, sort }))}
          scopeToView={scoped} setScopeToView={setScoped} onOpen={openProject} onPoint={(p) => map.current?.point(p)} />
        <p className="mt-3 text-[13px] leading-relaxed text-ink-soft">
          一棟房子是一個建案，牌子上是一坪幾萬，灰字是近一年沒有成交的舊價格。完工的建案，近兩年轉售有 3 筆以上就用轉售價；其他用近一年的預售，不到 3 筆才用歷來預售的中位數。
          {filters.rooms !== "all" ? "選了房型後，牌子改顯示該房型的總價。" : ""}來源：內政部實價登錄。
        </p>
      </>;

  return (
    <main className="relative h-full overflow-hidden bg-deep">
      <h1 className="sr-only">{title}</h1>
      {geo && shown && (
        <IslandMap handle={map} geo={geo} blocks={all} input={input}
          town={street.town} stops={street.stops} start={start} onView={onView} padRight={cover.right} padBottom={cover.bottom}
          onArea={goArea} onProject={openProject} onHint={hint}
          label={near ? `${picked ? `${picked.name}的` : ""}街道立體圖，畫面範圍有 ${street.list.length} 個建案，按「看建案」有同樣的清單。`
            : picked ? `${picked.name}的立體圖，島上有 ${picked.projects.length} 個建案，按「看建案」有同樣的清單。`
            : `${here ?? "全台灣"}立體島圖，每個${unit}一座島，越高一坪越貴，按左下的「看清單」有同樣的內容。`} />
      )}
      {!shown && (
        <div role="status" className="absolute inset-0 grid place-content-center gap-3 text-center text-[16px] text-white">
          {failed ? <>行情資料暫時載不進來。
            <button type="button" onClick={load} className="mx-auto h-11 rounded-lg border-0 bg-sun px-5 font-bold text-ink">再試一次</button>
          </> : "正在讀取實價登錄…"}
        </div>
      )}

      <div className="absolute left-4 top-4 z-20 flex items-start gap-2 max-mob:left-3 max-mob:right-3 max-mob:top-3">
        <div data-over-map className={`${float} flex-none bg-deep! px-2.5 py-1`}><Brand /></div>
        {finding
          ? <SearchBox query={query} setQuery={setQuery} suggestions={suggestions} onPick={pickSuggestion} onDismiss={() => setFinding(false)}
              placeholder="地名或建案" label="搜尋地名或建案" className={`${float} w-[320px] max-mob:w-auto max-mob:flex-1`} />
          : <button data-over-map type="button" aria-label="搜尋地名或建案" onClick={() => setFinding(true)} className={round}><Search className="size-5" /></button>}
      </div>

      {/* 左下一塊牌子:說現在在哪、牌子上的數字是什麼。面板打開時同樣的內容已經在面板上,只留「回到海上」 */}
      {shown && (!open || picked || near) && (
        <div data-over-map className={`${float} absolute bottom-4 left-4 z-20 flex max-w-[calc(100%-88px)] items-stretch overflow-hidden max-mob:bottom-9 max-mob:left-3 max-mob:max-w-[calc(100%-24px)] ${open ? "max-mob:hidden" : ""}`}>
          {!whole && (
            <button type="button" onClick={backToSea} aria-label={picked || near ? "回到海上" : "回到全台灣"} title={picked || near ? "回到海上" : "回到全台灣"}
              className={`grid min-h-12 w-12 flex-none place-items-center border-0 bg-transparent text-ink hover:bg-foam ${open ? "" : "border-r border-solid border-line"}`}><ArrowLeft className="size-5" /></button>
          )}
          {!open && <button type="button" onClick={() => setPanel(listed ? "list" : "places")}
            className="flex min-w-0 items-center gap-3 border-0 bg-transparent py-2.5 pl-4 pr-3 text-left text-ink hover:bg-foam">
            <span className="min-w-0">
              <b className="block truncate text-[17px] leading-snug">{picked ? picked.name : near ? "這附近" : here ?? "全台灣"}</b>
              <span className="block truncate text-[14px] leading-snug text-ink-soft tabular-nums">
                {picked ? picked.price == null ? "成交太少，不標價" : `一坪 ${picked.price} 萬，近一年 ${wan(picked.deals)} 筆`
                  : near ? "還沒踏上任何一座島" : "數字是一坪幾萬，越高越貴"}
              </span>
            </span>
            <span className="flex flex-none items-center text-[14px] font-bold text-sea">{listed ? `看 ${nearby.toLocaleString()} 個建案` : "看清單"}<ChevronRight className="size-4" aria-hidden="true" /></span>
          </button>}
        </div>
      )}
      <div data-over-map className="absolute bottom-10 z-20 grid gap-1.5 max-mob:hidden" style={{ right: cover.right + 16 }}>
        <button type="button" aria-label="放大" onClick={() => map.current?.zoom(1 / 1.6)} className={round}><Plus className="size-5" /></button>
        <button type="button" aria-label="縮小" onClick={() => map.current?.zoom(1.6)} className={round}><Minus className="size-5" /></button>
      </div>

      {project ? (
        <Panel title={project.name} back={panel === "list"} onClose={closePanel}
          sub={`${placeName(project.city, project.district)}${street.loading || placeOf(project) ? "" : "。登錄的地址標不出確切位置，地圖只帶你到這一區。"}`}>
          <ProjectDrawer city={project.city} district={project.district} name={project.name}
            saved={saved.some((p) => p.key === refKey(project))}
            onToggleSaved={street.byKey.has(refKey(project)) ? () => toggleSaved(summaryFromFeature(street.byKey.get(refKey(project))!)) : undefined} />
        </Panel>
      ) : panel === "places" ? (
        <Panel title={here ?? "全台灣"} onClose={closePanel}>
          <PlacesPanel level={level} onLevel={(v) => patch({ level: v })} blocks={blocks} unit={unit} whole={whole} asOf={data?.as_of ?? null} onPick={(b) => goArea(b.key)} />
        </Panel>
      ) : panel === "list" ? (
        <Panel title={picked ? picked.name : "這附近的建案"} onClose={closePanel} sub={picked ? `${cityDisplay(picked.city)}${picked.district !== picked.name ? picked.district : ""}` : undefined}>
          {picked
            ? <AreaPanel block={picked} onOpen={openProject}
                onPoint={(p) => map.current?.point(p)} onStreets={() => map.current?.approach([picked.cx, picked.cy], STREET_ZOOM + 1.2)}>
                {near && projectList}
              </AreaPanel>
            : projectList}
        </Panel>
      ) : null}
      <ComparePanel open={comparing} saved={saved} onClose={() => setComparing(false)} onRemove={toggleSaved} onOpen={openProject} />
    </main>
  );
}
