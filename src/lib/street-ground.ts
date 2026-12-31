import * as THREE from "three";
import type { Map as StreetMap } from "maplibre-gl";
import { toLngLat, toXY, zoomOf, type XY } from "@/lib/island-geo";
import { BASE_STYLE, streetStyle } from "@/lib/street-style";

// 島面上的街道:背景開一張看不見的 MapLibre 畫街道(正上方俯視),每次畫好就整張貼到 3D 地面。
// 貼圖記得自己對應的地面範圍,所以鏡頭移動時街道牢牢黏在地上;看到邊緣或遠近差太多才重畫一張。

/** 鏡頭看得到的地面:中心、每 px 幾單位、轉了多少、寬高(px,以鏡頭方向為準) */
export type Shot = { x: number; y: number; unit: number; turn: number; w: number; h: number };
export type StreetStatus = "off" | "loading" | "ready" | "failed";

const SPARE = 1.3;               // 多畫一圈,平移時不必每一格都重畫
const HURRY_MS = 200;            // 移動中最快多久重畫一次
const PATIENCE_MS = 700;         // 圖磚遲遲沒到齊,先用手上有的
const FIRST_MS = 4000;           // 第一張等久一點:還沒到齊的那張只有一片底色,寧可先看島面的草地
const STEP = 128;                // 畫布尺寸以此為單位,免得每次都重新配置
const MAX_SIDE = 3072;           // 超大螢幕改用粗一點的街道圖,不無限加大畫布

/** 實際要畫的範圍:多留一圈、對齊尺寸刻度;太大就把比例尺放粗 */
export function plan(shot: Shot): Shot {
  const coarse = Math.max(1, (Math.max(shot.w, shot.h) * SPARE) / MAX_SIDE), side = (v: number) => Math.min(MAX_SIDE, Math.ceil((v * SPARE) / coarse / STEP) * STEP);
  return { ...shot, unit: shot.unit * coarse, w: side(shot.w), h: side(shot.h) };
}

/** 世界座標 → 貼圖座標(0–1):由貼圖中心、右緣中點、上緣中點三個地面位置決定 */
export function groundMatrix(center: XY, right: XY, top: XY): THREE.Matrix3 {
  const ax = (right[0] - center[0]) * 2, ay = (right[1] - center[1]) * 2, bx = (top[0] - center[0]) * 2, by = (top[1] - center[1]) * 2;
  const det = ax * by - ay * bx, [cx, cy] = center;
  const m = [by / det, -bx / det, -ay / det, ax / det];
  return new THREE.Matrix3().set(m[0], m[1], 0.5 - m[0] * cx - m[1] * cy, m[2], m[3], 0.5 - m[2] * cx - m[3] * cy, 0, 0, 1);
}

/** 手上那張街道圖還夠不夠用:看得到的範圍有沒有超出、遠近與方向差多少 */
export function covers(have: Shot, want: Shot, settled: boolean): boolean {
  const ratio = have.unit / plan(want).unit, twist = Math.abs(Math.atan2(Math.sin(have.turn - want.turn), Math.cos(have.turn - want.turn)));
  if (settled ? Math.abs(ratio - 1) > 0.02 || twist > 0.01 : ratio > 1.4 || ratio < 0.7 || twist > 0.2) return false;
  const dx = want.x - have.x, dy = want.y - have.y, c = Math.cos(have.turn), s = Math.sin(have.turn);
  return Math.abs(dx * c + dy * s) + (want.w * want.unit) / 2 <= (have.w * have.unit) / 2 + 1e-6
    && Math.abs(-dx * s + dy * c) + (want.h * want.unit) / 2 <= (have.h * have.unit) / 2 + 1e-6;
}

/** 從 a 換到 b,是不是同一帶、差不多遠近:是的話直接換上,不是就重新淡入。
 *  往裡放大可以差多一點:舊的那張只是比較糊,總比先變成空地好 */
export const touches = (a: Shot, b: Shot) => Math.log(a.unit / b.unit) < 2.8 && Math.log(a.unit / b.unit) > -1.4
  && Math.abs(a.x - b.x) < (a.w * a.unit + b.w * b.unit) / 2 && Math.abs(a.y - b.y) < (a.h * a.unit + b.h * b.unit) / 2;

export class StreetGround {
  status: StreetStatus = "off";
  readonly uniforms = {
    uMap: { value: new THREE.DataTexture(new Uint8Array([239, 233, 211, 255]), 1, 1) as THREE.Texture },
    uMapAt: { value: new THREE.Matrix3() },
    uMapOn: { value: 0 },        // 街道蓋多少;由 island-world 慢慢加上去,不會突然冒出來
  };
  private map: StreetMap | null = null;
  private box: HTMLDivElement | null = null;
  private asked: Shot | null = null;
  private shown: Shot | null = null;   // 現在貼在地上的那張
  private askedAt = 0;
  private wanted: { shot: Shot; settled: boolean } | null = null;
  private inkWidth = 0;
  private inkHeight = 0;
  private gone = false;
  private retryAt = 0;

  /** changed:街道圖換了新的一張,場景要重畫 */
  constructor(private renderer: THREE.WebGLRenderer, private maxPixels: number, private changed: () => void) {
    this.uniforms.uMap.value.needsUpdate = true;
  }

  /** 趁使用者停下來看島時先把街道畫筆準備好;第一次開要花零點幾秒,放在飛行途中會頓一下 */
  warm(shot: Shot) {
    if (this.map || this.status !== "off") return;
    this.wanted ??= { shot, settled: true };
    void this.open(true);
  }

  /** 每一格都可以叫:需要重畫時才真的動手 */
  want(shot: Shot, settled: boolean, now: number) {
    this.wanted = { shot, settled };
    if (!this.map) { if (this.status !== "loading" && now >= this.retryAt) void this.open(); return; }
    if (this.asked && covers(this.asked, shot, settled)) return;
    if (!settled && now - this.askedAt < HURRY_MS) return;
    this.draw(shot, now);
  }

  private async open(quiet = false) {
    this.status = "loading"; if (!quiet) this.changed();
    try {
      const [{ Map: Streets }, style] = await Promise.all([
        import("maplibre-gl"), fetch(BASE_STYLE).then((r) => { if (!r.ok) throw new Error(`街道底圖 ${r.status}`); return r.json(); }),
      ]);
      if (this.gone) return;
      const box = document.createElement("div");
      box.setAttribute("aria-hidden", "true"); box.inert = true;
      // 「減少動態效果」時 globals.css 會給每個元素一段極短的過場,改完尺寸馬上量會量到舊的,街道就一直是糊的
      box.style.cssText = "position:fixed;left:-10000px;top:0;width:256px;height:256px;pointer-events:none;transition:none!important";
      document.body.append(box);
      this.box = box;
      const map = new Streets({
        container: box, style: streetStyle(style), interactive: false, attributionControl: false, fadeDuration: 0, trackResize: false,
        renderWorldCopies: false, maxZoom: 20, center: toLngLat(0, 0), zoom: 12,
      });
      this.map = map;
      map.on("render", () => this.lift(false));
      map.on("idle", () => this.lift(true));
      if (this.wanted) this.draw(this.wanted.shot, performance.now());
    } catch (e) {
      console.error("[street-ground]", e);
      this.status = "failed"; this.retryAt = performance.now() + 8000; this.changed();
    }
  }

  private draw(shot: Shot, now: number) {
    const map = this.map!, next = plan(shot), { w, h } = next;
    if (this.box!.clientWidth !== w || this.box!.clientHeight !== h) {
      this.box!.style.width = `${w}px`; this.box!.style.height = `${h}px`;
      map.setPixelRatio(Math.max(0.75, Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(this.maxPixels / (w * h)))));
      map.resize();
    }
    map.jumpTo({ center: toLngLat(shot.x, shot.y), zoom: zoomOf(next.unit), bearing: (-shot.turn * 180) / Math.PI });
    this.asked = next; this.askedAt = now;
  }

  /** 把剛畫好的街道搬到 3D 地面。一定要在 MapLibre 畫完的同一刻搬,晚了它的畫布就清掉了 */
  private lift(done: boolean) {
    const map = this.map;
    if (!map || !this.asked || this.gone) return;
    // 樣式和圖磚清單還沒到之前,MapLibre 也會說「圖磚都齊了」,所以兩個一起看
    const waited = performance.now() - this.askedAt, ready = map.isStyleLoaded() && map.areTilesLoaded();
    const nearby = this.shown != null && touches(this.shown, this.asked);
    if (!done && !ready && waited < (nearby ? PATIENCE_MS : FIRST_MS)) return;
    const canvas = map.getCanvas(), w = this.box!.clientWidth, h = this.box!.clientHeight;
    const at = (px: number, py: number) => { const p = map.unproject([px, py]); return toXY(p.lng, p.lat); };
    const old = this.uniforms.uMap.value;
    if (!(old instanceof THREE.CanvasTexture) || this.inkWidth !== canvas.width || this.inkHeight !== canvas.height) {
      old.dispose();
      const fresh = new THREE.CanvasTexture(canvas);
      fresh.colorSpace = THREE.SRGBColorSpace; fresh.generateMipmaps = false; fresh.minFilter = THREE.LinearFilter;
      this.uniforms.uMap.value = fresh; this.inkWidth = canvas.width; this.inkHeight = canvas.height;
    }
    this.uniforms.uMap.value.needsUpdate = true;
    this.renderer.initTexture(this.uniforms.uMap.value);
    this.uniforms.uMapAt.value.copy(groundMatrix(at(w / 2, h / 2), at(w, h / 2), at(w / 2, 0)));
    if (!nearby) this.uniforms.uMapOn.value = 0;   // 飛到別的地方去了:新的一張重新淡入
    this.shown = this.asked; this.status = "ready";
    this.changed();
  }

  dispose() {
    this.gone = true;
    this.map?.remove(); this.box?.remove(); this.uniforms.uMap.value.dispose();
    this.map = null;
  }
}
