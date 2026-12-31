"use client";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { IslandGeo, XY } from "@/lib/island-geo";
import type { Block, Hit, ProjectRef, SceneInput, Stop, TownHouse, View } from "@/lib/island-blocks";
import { IslandWorld } from "@/lib/island-world";
import { STREET_FADE } from "@/lib/map-const";
import type { StreetStatus } from "@/lib/street-ground";
import { cn } from "@/lib/utils";
import "maplibre-gl/dist/maplibre-gl.css";

export type IslandMapHandle = {
  approach: (at: XY, zoom: number) => void; leave: () => void;
  frame: (city: string) => void; overview: (outward?: boolean) => void;
  zoom: (factor: number) => void; point: (p: ProjectRef | null) => void;
  prepare: (geo: IslandGeo, blocks: Block[]) => void;   // 可能要去的圖,有空先蓋好
};
export type IslandMapProps = {
  geo: IslandGeo; blocks: Block[]; input: SceneInput; label: string;
  onArea?: (key: string) => void; onProject?: (p: ProjectRef) => void;
  onHint?: (key: string) => void;   // 指到某座島:可能要去,先準備資料
  still?: boolean;               // 嵌在長頁面裡的島:不攔捲動、不能拖曳縮放,也不換成街道
  town?: TownHouse[]; stops?: Stop[];   // 放大到街道後的建案與車站
  start?: { lng: number; lat: number; zoom: number } | null;   // 一開場就在這裡(從網址還原)
  onView?: (v: View) => void;    // 鏡頭停下來時回報
  padRight?: number; padBottom?: number;   // 被面板蓋住的 px:島移到看得見的那一塊中間
};

const DRAG_SLOP = 6;
/** 放手前這段時間內的移動算進滑行速度;放手前停了一下就不滑 */
const SWIPE_MS = 90;
/** 一格的時間拿幾成來蓋下一張圖:剩下的留給畫面,飛行才不會頓 */
const BUILD_SHARE = 0.5;
const REST_MS = 140;             // 停多久才算「停下來」
const WAVE_MS = 40;              // 沒有操作時只有海浪在動,降到每秒 25 格省電

/** 3D 島圖:管畫布、手勢與動畫節拍;世界長什麼樣交給 IslandWorld */
const IslandMap = forwardRef<IslandMapHandle, IslandMapProps>(function IslandMap({ geo, blocks, input, label, onArea, onProject, onHint, still, town, stops, start, onView, padRight = 0, padBottom = 0 }, ref) {
  const canvas = useRef<HTMLCanvasElement>(null), overlay = useRef<HTMLCanvasElement>(null);
  const world = useRef<IslandWorld | null>(null);
  const live = useRef(input);
  const dirty = useRef(true);
  const [broken, setBroken] = useState(false);
  const [streets, setStreets] = useState<StreetStatus>("off");
  const first = useRef(start), firstGeo = useRef(geo), report = useRef(onView);
  useEffect(() => { report.current = onView; });

  useEffect(() => {
    const el = canvas.current!, g = overlay.current!.getContext("2d")!;
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    let w: IslandWorld;
    try { w = new IslandWorld(el, g, firstGeo.current, coarse, still ? undefined : () => { dirty.current = true; }); } catch { setBroken(true); return; }
    if (first.current) w.jump(first.current);
    world.current = w;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0, last = 0, drawn = 0, settled = 0, zoom = 0, told: StreetStatus = "off", seen = true;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const cw = el.clientWidth, ch = el.clientHeight;
      if (!seen || !cw || !ch) return;
      w.resize(cw, ch, Math.min(coarse ? 1.75 : 2, Math.max(1, window.devicePixelRatio || 1)));
      if (w.work(w.ready ? Math.min(17, now - last) * BUILD_SHARE : 24)) dirty.current = true;
      if (!w.ready) return;
      const moving = w.step(calm.matches ? Infinity : Math.min(40, now - (last || now - 16)));
      last = now;
      if (moving || dirty.current) { dirty.current = false; w.render(now, live.current, false); if (moving || w.fading) dirty.current = true; drawn = now; }
      else if (!calm.matches && now - drawn >= WAVE_MS) { w.render(now, live.current, true); drawn = now; }
      if (w.movedAt > settled && now - w.movedAt > REST_MS) {
        settled = now; dirty.current = true;
        const box = el.getBoundingClientRect();
        w.covered = [...(el.parentElement?.querySelectorAll("[data-over-map]") ?? [])].map((o) => { const r = o.getBoundingClientRect(); return [r.left - box.left, r.top - box.top, r.width, r.height]; });
        const v = w.settle();
        zoom = v.zoom;
        report.current?.(v);
      }
      if (!moving) w.idle(now);
      const status = zoom > STREET_FADE[0] ? w.streetStatus : "off";
      if (status !== told) { told = status; setStreets(status); }
    };
    frame = requestAnimationFrame(tick);
    const ro = new ResizeObserver(() => { dirty.current = true; });
    ro.observe(el);
    const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; dirty.current = true; });
    io.observe(el);
    // React 的 onWheel 是 passive,攔不住整頁捲動,所以自己掛
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const box = el.getBoundingClientRect();
      w.zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.005), e.clientX - box.left, e.clientY - box.top);
      dirty.current = true;
    };
    const lost = (e: Event) => { e.preventDefault(); setBroken(true); };
    if (!still) el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("webglcontextlost", lost);
    return () => {
      cancelAnimationFrame(frame); ro.disconnect(); io.disconnect();
      el.removeEventListener("wheel", wheel); el.removeEventListener("webglcontextlost", lost);
      w.dispose(); world.current = null;
    };
  }, [still]);

  useEffect(() => {
    const w = world.current;
    if (!w) return;
    live.current = input;
    firstGeo.current = geo;
    w.show(geo, blocks, input.selected);
    dirty.current = true;
  }, [blocks, input, geo, still]);

  useEffect(() => { world.current?.setPad({ right: padRight, bottom: padBottom }); dirty.current = true; }, [padRight, padBottom, geo, still]);
  useEffect(() => { world.current?.setTown(town ?? []); world.current?.setStops(stops ?? []); dirty.current = true; }, [town, stops, geo, still]);

  const hint = useRef(onHint);
  useEffect(() => { hint.current = onHint; });
  const hover = useCallback((hit: Hit | null) => {
    if (canvas.current) canvas.current.style.cursor = hit ? "pointer" : "";
    if (!world.current?.point(hit)) return;
    dirty.current = true;
    if (hit && "area" in hit) hint.current?.(hit.area);
  }, []);
  useImperativeHandle(ref, () => {
    const act = (f: (w: IslandWorld) => void) => { if (world.current) { f(world.current); dirty.current = true; } };
    return {
      approach: (at, zoom) => act((w) => w.approach(at, zoom)), leave: () => act((w) => w.leave()),
      frame: (city) => act((w) => w.frame(city)), overview: (outward) => act((w) => w.overview(outward)), zoom: (factor) => act((w) => w.nudge(factor)),
      point: (p) => hover(p && { project: p }), prepare: (g, b) => world.current?.prepare(g, b),
    };
  }, [hover]);

  // 拖曳平移(放手後會滑一段)、右鍵或 Shift 拖曳轉向、兩指縮放與轉向;沒拖動就算點擊
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef({ moved: 0, pinch: 0, angle: 0, turning: false });
  const trail = useRef<{ t: number; x: number; y: number }[]>([]);
  const spot = (e: React.PointerEvent) => {
    const box = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  const pair = () => { const [a, b] = [...fingers.current.values()]; return { a, b, d: Math.hypot(a.x - b.x, a.y - b.y), angle: Math.atan2(b.y - a.y, b.x - a.x) }; };
  const release = (e: React.PointerEvent, click: boolean) => {
    if (!fingers.current.delete(e.pointerId)) return;
    const g = gesture.current, last = trail.current.filter((p) => e.timeStamp - p.t <= SWIPE_MS);
    if (click && !still && !fingers.current.size && !g.turning && g.moved > DRAG_SLOP && last.length > 1 && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const a = last[0], b = last[last.length - 1], ms = Math.max(8, e.timeStamp - a.t);
      world.current?.fling((b.x - a.x) / ms, (b.y - a.y) / ms); dirty.current = true;
    }
    trail.current = [];
    gesture.current.pinch = 0;
    if (!click || e.button === 2 || fingers.current.size || gesture.current.moved > DRAG_SLOP) return;
    const { x, y } = spot(e), hit = world.current?.hit(x, y);
    if (!hit) return;
    if ("project" in hit) onProject?.(hit.project); else onArea?.(hit.area);
  };

  if (broken) return (
    <p role="status" className="absolute inset-0 grid place-content-center px-6 text-center text-[16px] text-white">
      這個瀏覽器開不了 3D 島圖，清單和搜尋仍可照常使用。
    </p>
  );
  return (
    <>
      <canvas ref={canvas} role="img" aria-label={label}
        className={cn("absolute inset-0 size-full", still ? "touch-pan-y" : "cursor-grab touch-none active:cursor-grabbing")}
        onContextMenu={(e) => { if (!still) e.preventDefault(); }}
        onPointerDown={(e) => {
          if (!still) { e.currentTarget.setPointerCapture(e.pointerId); world.current?.grab(); }
          const hit = e.pointerType !== "mouse" ? world.current?.hit(spot(e).x, spot(e).y) : null;
          if (hit && "area" in hit) onHint?.(hit.area);
          trail.current = [];
          if (!fingers.current.size) gesture.current = { moved: 0, pinch: 0, angle: 0, turning: e.button === 2 || e.shiftKey };
          fingers.current.set(e.pointerId, spot(e));
          if (fingers.current.size === 2) { const p = pair(); gesture.current = { moved: DRAG_SLOP + 1, pinch: p.d, angle: p.angle, turning: false }; }
        }}
        onPointerMove={(e) => {
          const w = world.current, was = fingers.current.get(e.pointerId), now = spot(e);
          if (!w) return;
          if (!was) { if (e.pointerType === "mouse") hover(w.hit(now.x, now.y)); return; }
          fingers.current.set(e.pointerId, now);
          const g = gesture.current;
          g.moved += Math.hypot(now.x - was.x, now.y - was.y);
          if (still) return;
          if (fingers.current.size === 2 && g.pinch) {
            const p = pair();
            if (p.d > 0) w.zoom(g.pinch / p.d, (p.a.x + p.b.x) / 2, (p.a.y + p.b.y) / 2);
            const twist = Math.atan2(Math.sin(p.angle - g.angle), Math.cos(p.angle - g.angle));
            w.turn(twist);
            g.pinch = p.d; g.angle = p.angle; dirty.current = true;
            return;
          }
          if (g.moved <= DRAG_SLOP) return;
          if (g.turning) w.turn((was.x - now.x) * 0.006);
          else {
            w.pan(was.x, was.y, now.x - was.x, now.y - was.y);
            trail.current.push({ t: e.timeStamp, ...now }); if (trail.current.length > 24) trail.current.shift();
          }
          dirty.current = true;
        }}
        onPointerLeave={() => hover(null)}
        onPointerUp={(e) => release(e, true)}
        onPointerCancel={(e) => release(e, false)} />
      <canvas ref={overlay} aria-hidden="true" className="pointer-events-none absolute inset-0 size-full" />
      {streets !== "off" && (
        <p data-over-map style={{ right: padRight + 6, bottom: padBottom + 6 }} className="absolute rounded bg-white/85 px-1.5 py-0.5 text-[11px] leading-normal text-ink [&_a]:text-ink">
          {streets === "loading" && <b role="status">街道載入中… </b>}
          {streets === "failed" && <b role="status">街道暫時載不進來，稍後會再試。 </b>}
          <a href="https://openfreemap.org" target="_blank" rel="noopener noreferrer">OpenFreeMap</a>{" "}
          <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener noreferrer">© OpenMapTiles</a>{" "}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap</a>
        </p>
      )}
    </>
  );
});
export default IslandMap;
