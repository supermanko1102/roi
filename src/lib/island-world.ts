import * as THREE from "three";
import { cityByName } from "@/lib/cities";
import { inRing } from "@/lib/geo";
import { signedArea, toLngLat, toXY, unitAt, zoomOf, type IslandGeo, type XY } from "@/lib/island-geo";
import { canAfford, pingFor, priceCeiling } from "@/lib/island-core";
import {
  RISE, onLand, refKey, targetHeight, type Block, type Camera, type Hit, type ProjectRef, type SceneInput, type Stop, type TownHouse, type View,
} from "@/lib/island-blocks";
import { TIER, terrace, type Terrain } from "@/lib/island-terrain";
import { FLATTEN, MAX_ZOOM, STREET_FADE, STREET_ZOOM } from "@/lib/map-const";
import { StreetGround, type Shot, type StreetStatus } from "@/lib/street-ground";

// 島圖的 3D 世界(three.js,不碰 React)。全部由資料生成,沒有外部模型檔。
// 座標:1 單位=10 公尺,x 向東、z 向南、y 向上。
// 遠看是一座座島;放大後同一個場景的地面換成街道(street-ground),島壓平,建案站到真正的位置。
// 地形=價格:每座島是一層層往上的梯田(island-terrain),一階=一坪貴 20 萬;綠色長到預算為止,再上去是岩石和雪。
// 房子只表示「這裡有一個建案」,每棟長得一模一樣。
// 每座島的高度與單價放在一張小貼圖(uData),shader 依島的編號查表;改預算不必重建幾何。

const SEA = 0x0b4f78, INK = "#10222e", ROOF = "#d8402f", SUN = "#ffcf33";
const FONT = "'PingFang TC','Noto Sans TC','Microsoft JhengHei',sans-serif";
const FOV = 26;
const REF_SCALE = 0.168;
const SHALLOWS = 900;           // 海床貼圖比陸地多畫這麼寬的淺灘
/** 走到街道上、或沒有「整片海」可以退回去時,離島後看多寬 */
const OFFING = 2300;

type RGB = [number, number, number];
type Tint = [at: number, ...rgb: RGB];
// 預算以下是綠地,離上限越遠越濃綠;超出預算的依單價換地貌:沙→赭→岩→雪
const GREEN: Tint[] = [[0, 156, 194, 92], [0.2, 118, 176, 76], [0.5, 82, 152, 66], [1, 56, 126, 60]];
const ROCK: Tint[] = [[40, 220, 192, 132], [70, 208, 166, 110], [100, 186, 142, 110], [130, 176, 156, 146], [160, 222, 222, 224], [200, 250, 252, 254]];
const SAND: RGB = [214, 200, 158];
/** 看街道時每座島都降成一片這麼高的平地:高低在島圖上講完了,街上不要被山擋住 */
const FLAT = 5;

const linear = (c: number) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const vec3 = (c: readonly number[]) => `vec3(${c.map((v) => linear(v).toFixed(4)).join(", ")})`;
/** 色階寫成 GLSL 的一串 mix */
const ramp = (stops: Tint[], v: string) => stops.slice(1).reduce((out, [at, ...rgb], i) =>
  `mix(${out}, ${vec3(rgb)}, clamp((${v} - ${stops[i][0].toFixed(3)}) / ${(at - stops[i][0]).toFixed(3)}, 0.0, 1.0))`, vec3(stops[0].slice(1)));

/** 固定種子的亂數:同一份資料永遠長出同一片地形 */
function random(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

// ── 共用 shader 片段 ─────────────────────────────────────────

const NOISE = /* glsl */`
float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(h21(i), h21(i+vec2(1,0)), f.x), mix(h21(i+vec2(0,1)), h21(i+vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ return vnoise(p)*0.55 + vnoise(p*2.1+7.3)*0.3 + vnoise(p*4.3+3.1)*0.15; }
`;
/** uData:每座島一格 (高度, 露出多少, 一坪單價·0=沒有行情, 是否被指著) */
const TABLE = /* glsl */`
uniform highp sampler2D uData; uniform float uExag; uniform float uUnit; uniform float uStreet; uniform float uLift; uniform float uCeiling; uniform float uHouse; uniform float uClose;
vec4 isle(float id){ return texelFetch(uData, ivec2(int(id + 0.5), 0), 0); }
/** 第 tier 階的高度;看街道時各階一起降成平地,路才不會斷 */
float climb(vec4 st, float tier){ return tier < 0.5 ? 0.0 : mix(min(tier * ${(TIER * RISE).toFixed(3)}, st.x), min(st.x, ${FLAT.toFixed(1)}), uStreet); }
/** 第 tier 階相當於一坪幾萬 */
float worth(vec4 st, float tier){ return min(tier * ${TIER.toFixed(1)}, st.z); }
`;
/** 地面上某一點的街道顏色;a=要蓋多少(貼圖範圍外、街道還沒載好都是 0) */
const STREETS = /* glsl */`
uniform sampler2D uMap; uniform mat3 uMapAt; uniform float uMapOn; uniform float uStreet; uniform float uLift;
vec4 street(vec2 ground){ vec2 q = (uMapAt * vec3(ground.x, -ground.y, 1.0)).xy;
  vec2 e = smoothstep(vec2(0.0), vec2(0.02), q) * smoothstep(vec2(0.0), vec2(0.02), 1.0 - q);
  return vec4(texture2D(uMap, q).rgb, e.x * e.y * uMapOn * uStreet); }
`;

type Uniforms = Record<string, THREE.IUniform>;

/** 在標準材質裡換掉「頂點位置」與「底色」,光影、陰影仍用 three 內建的 */
function patch(material: THREE.Material, uniforms: Uniforms, vertex: { head: string; body: string }, fragment?: { head: string; color: string; normal?: string; emissive?: string }) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${TABLE}${vertex.head}`)
      .replace("#include <begin_vertex>", `vec3 transformed = vec3(position);\n${vertex.body}`);
    if (!fragment) return;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nuniform float uUnit; uniform float uTime;\n${NOISE}${STREETS}${fragment.head}`)
      .replace("#include <color_fragment>", fragment.color)
      .replace("#include <normal_fragment_maps>", fragment.normal ?? "")
      .replace("#include <emissivemap_fragment>", fragment.emissive ?? "");
  };
  material.customProgramCacheKey = () => vertex.head + vertex.body + (fragment?.color ?? "");
  return material;
}

// ── 島的幾何 ────────────────────────────────────────────────

/** 削圓轉角並把長邊切短,崖壁才有足夠的面可以凹凸 */
function coast(ring: XY[], edge: number): XY[] {
  const cut: XY[] = [];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    cut.push([p[0] * 0.78 + q[0] * 0.22, p[1] * 0.78 + q[1] * 0.22], [p[0] * 0.22 + q[0] * 0.78, p[1] * 0.22 + q[1] * 0.78]);
  });
  const out: XY[] = [];
  cut.forEach((p, i) => {
    const q = cut[(i + 1) % cut.length], n = Math.max(1, Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) / edge));
    for (let k = 0; k < n; k++) out.push([p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n]);
  });
  return out;
}
const outward = (r: XY[]): XY[] => r.map((_, i) => {
  const a = r[(i + r.length - 1) % r.length], b = r[(i + 1) % r.length], dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1;
  return [dy / d, -dx / d];
});

class Mesh3 {
  pos: number[] = []; extra: number[] = []; tier: number[] = []; index: number[] = [];
  /** extra = (島編號, 這一階裡的高度比例 0–1, 絕對高度, 是否頂面);tier = 第幾階 */
  add(x: number, y: number, id: number, t: number, lift: number, top: number, tier = 1) {
    this.pos.push(x, 0, -y); this.extra.push(id, t, lift, top); this.tier.push(tier);
    return this.pos.length / 3 - 1;
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("aLand", new THREE.Float32BufferAttribute(this.extra, 4));
    g.setAttribute("aTier", new THREE.Float32BufferAttribute(this.tier, 1));
    g.setIndex(this.index);
    return g;
  }
}

/** 最下面一階的海岸由下往上內縮:底下是沙灘,中段岩壁凹凸不平,頂端一圈草皮再接平整的島面 */
const LEVELS: [t: number, out: number, rough: number][] =
  [[0, 0.09, 0.02], [0.05, 0.045, 0.03], [0.2, 0.02, 0.05], [0.42, 0.005, 0.06], [0.64, -0.012, 0.055], [0.84, -0.02, 0.045], [1, -0.03, 0.012]];

type Land = { shore: XY[]; terrain: Terrain };
function raise(mesh: Mesh3, foam: { pos: number[]; dir: number[]; index: number[] }, b: Block, id: number): Land[] {
  const paved = (outer: XY[], holes: XY[][], corners: number[]) => {
    const v = (r: XY[]) => r.map(([x, y]) => new THREE.Vector2(x, y));
    for (const [p, q, r] of THREE.ShapeUtils.triangulateShape(v(outer), holes.map(v))) mesh.index.push(corners[p], corners[q], corners[r]);
  };
  return b.rings.map((ring) => {
    const area = signedArea(ring), radius = Math.sqrt(area / Math.PI), next = random(hash(b.key) + ring.length);
    const line = coast(ring, Math.max(5, Math.min(34, radius * 0.16))), out = outward(line), n = line.length;
    const size = Math.min(radius, 90), terrain = terrace(line, b.price), rim0 = Math.min(size * 0.1, terrain.step * 0.5);
    const rows = LEVELS.map(([t, o, rough]) => line.map((p, i) => {
      const d = size * (o + (next() - 0.5) * 2 * rough * (t > 0 && t < 1 ? 1 : 0.4));
      return mesh.add(p[0] + out[i][0] * d, p[1] + out[i][1] * d, id, Math.max(0, t + (t > 0.1 && t < 0.9 ? (next() - 0.5) * 0.07 : 0)), t === 0 ? -1.2 : 0, 0);
    }));
    for (let k = 0; k + 1 < rows.length; k++) for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, a = rows[k][i], c = rows[k][j], d = rows[k + 1][j], e = rows[k + 1][i];
      mesh.index.push(a, c, d, a, d, e);
    }
    // 島面:外緣一圈微微隆起的草皮,往內接平
    const rim = line.map((p, i) => mesh.add(p[0] - out[i][0] * rim0 * 0.3, p[1] - out[i][1] * rim0 * 0.3, id, 1, 0, 1));
    const flat: XY[] = line.map((p, i) => [p[0] - out[i][0] * rim0, p[1] - out[i][1] * rim0]);
    const inner = flat.map((p) => mesh.add(p[0], p[1], id, 1, Math.min(2.4, size * 0.03), 1));
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; mesh.index.push(rim[i], rim[j], inner[j], rim[i], inner[j], inner[i]); }
    // 往上一階階的梯田:每一階是一圈斜坡加一片平台,中間讓給再上一階
    for (const { tier, outer, holes } of terrain.terraces) {
      const hollow = holes.flat().map((p) => mesh.add(p[0], p[1], id, 1, 0, 1, tier));
      if (tier === 1) { paved(flat, holes, [...inner, ...hollow]); continue; }
      const away = outward(outer), foot = terrain.step * 0.34;
      const slope = [0, 0.5, 1].map((t) => outer.map((p, i) => {
        const d = foot * (1 - t) * (0.75 + next() * 0.5);
        return mesh.add(p[0] + away[i][0] * d, p[1] + away[i][1] * d, id, t, 0, 0, tier);
      }));
      for (let k = 0; k < 2; k++) for (let i = 0; i < outer.length; i++) {
        const j = (i + 1) % outer.length, a = slope[k][i], c = slope[k][j], d = slope[k + 1][j], e = slope[k + 1][i];
        mesh.index.push(a, c, d, a, d, e);
      }
      paved(outer, holes, [...outer.map((p) => mesh.add(p[0], p[1], id, 1, 0, 1, tier)), ...hollow]);
    }
    // 浪花帶:沿岸往外的一圈
    const base = foam.pos.length / 3;
    line.forEach((p, i) => {
      const x = p[0] + out[i][0] * size * 0.06, y = p[1] + out[i][1] * size * 0.06;
      foam.pos.push(x, 0.5, -y, x, 0.5, -y);
      foam.dir.push(out[i][0], -out[i][1], 0, id, out[i][0], -out[i][1], 1, id);
    });
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, a = base + i * 2, c = base + j * 2;
      foam.index.push(a, a + 1, c + 1, a, c + 1, c);
    }
    return { shore: line, terrain };
  });
}

type Rect = [x: number, y: number, w: number, h: number];
/** 牌子原位擠不下時依序試的位置:[左右幾個牌寬, 上下幾個牌高] */
const ASIDE: XY[] = [[0, -1.1], [-1, 0], [1, 0], [0, 1.6], [-1, -1.1], [1, -1.1], [0, -2.2], [-1, 1.2], [1, 1.2], [0, 2.7], [-1.5, 0], [1.5, 0], [0, -3.3]];
const clash = (a: Rect, b: Rect) => a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];
const within = (x: number, y: number, [rx, ry, w, h]: Rect, pad = 0) => x >= rx - pad && x <= rx + w + pad && y >= ry - pad && y <= ry + h + pad;
const hitKey = (h: Hit | null) => (h == null ? "" : "area" in h ? `島${h.area}` : refKey(h.project));
const smooth = (a: number, b: number, v: number) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/** 一個建案在場景裡的樣子。島上是示意位置(散開不重疊),街道上是真正的位置;tier=站在第幾階 */
type Home = { project: ProjectRef; key: string; block: Block | null; id: number; at: XY; tier: number; price: number | null; deals: number; fresh: boolean; text: string; tone: TownHouse["tone"] };
/** 每棟房子都是同一個模型(寬、高、深、樓層高,以寬度為 1) */
const HOUSE = { w: 1, h: 0.96, d: 0.82, storey: 0.32, roof: 0.5, turn: 0.42 };
/** 島上的房子在畫面上多寬(px):不管哪座島都一樣大,只跟遠近有關 */
const housePx = (unit: number) => 20 - 15.4 * smooth(0.9, 4, unit) - 2 * smooth(6, 14, unit);
/** 街道上一個建案的占地(30 公尺見方);遠一點時放大到至少看得見、點得到 */
const LOT = 3, LOT_PX = 15;
/** 超出預算的牌子:沙色底,跟超出預算的地形同一家顏色 */
const OVER: [bg: string, fg: string] = ["#efe3c6", "#6b5836"];
const TONE: Record<TownHouse["tone"], [bg: string, fg: string]> = {
  plain: ["#fff", INK], soft: ["#eef3f6", "#51626e"], alert: ["#a23e2d", "#fff"],
};

export class IslandWorld {
  blocks: Block[] = [];
  hover: Hit | null = null;
  azimuth = 0;
  private turnTo = 0;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FOV, 1, 10, 60000);
  private sun = new THREE.DirectionalLight(0xfff0d6, 3.1);
  private world = new THREE.Group();
  private table = new Float32Array(4);
  private data = new THREE.DataTexture(this.table, 1, 1, THREE.RGBAFormat, THREE.FloatType);
  private sea: THREE.Mesh;
  private bed = { canvas: document.createElement("canvas"), map: null as THREE.CanvasTexture | null, x0: 0, y0: 0, x1: 1, y1: 1 };
  private u = {
    uData: { value: null as THREE.Texture | null }, uExag: { value: 6 }, uUnit: { value: 6 }, uTime: { value: 0 },
    uCeiling: { value: 50 }, uHouse: { value: 20 }, uClose: { value: 0 }, uMarked: { value: -1 }, uLit: { value: -1 }, uBed: { value: null as THREE.Texture | null }, uBedAt: { value: new THREE.Vector4(0, 0, 1, 1) },
    uStreet: { value: 0 }, uLift: { value: 1 },
    uMap: { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) as THREE.Texture }, uMapAt: { value: new THREE.Matrix3() }, uMapOn: { value: 0 },
  };
  private homes: Home[] = [];
  private lands: Land[][] = [];
  private small = false;         // 這一層的島普遍很小(生活圈)
  private town: Home[] = [];
  private townMeshes: THREE.Mesh[] = [];
  private houses: TownHouse[] = [];
  private stops: Stop[] = [];
  private streets: StreetGround | null = null;
  private presence: number[] = [];
  private cam: Camera = { x: 0, y: 0, w: 0 };      // w=0:還沒決定從哪裡開場
  private goal: Camera = { x: 0, y: 0, w: 0 };
  private offshore: Camera | "home" | null = null;
  private home = true;           // 鏡頭還停在「整片海入鏡」,使用者沒動過
  private landed: Block | null = null;
  private refit = false;
  private fitted = false;        // 鏡頭還停在「整座島剛好入鏡」,使用者沒動過
  private start: { lng: number; lat: number; zoom: number } | null = null;
  /** 被按鈕蓋住的地方,牌子不要放在底下 */
  covered: [x: number, y: number, w: number, h: number][] = [];
  private tags: { rect: Rect; hit: Hit }[] = [];
  private doors: { rect: Rect; hit: Hit; depth: number }[] = [];
  private size = { w: 0, h: 0 };
  private pitch = 0.9;

  /** onStreets:街道要疊在島上時才傳;畫面需要重畫就會被呼叫。不傳=只看島,不載街道 */
  constructor(canvas: HTMLCanvasElement, private overlay: CanvasRenderingContext2D, private geo: IslandGeo, private light: boolean, onStreets?: () => void) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.scene.background = new THREE.Color(SEA);
    if (onStreets) { this.streets = new StreetGround(this.renderer, light ? 2.4e6 : 6e6, onStreets); Object.assign(this.u, this.streets.uniforms); }
    this.scene.add(new THREE.HemisphereLight(0xdcf1ff, 0x5f9bb0, 2.25), this.sun, this.sun.target, this.world);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.setScalar(light ? 1024 : 2048);
    this.sun.shadow.bias = -0.0004;

    this.sea = this.ocean();
    this.scene.add(this.sea);
    this.layBed();
  }

  /** 換一張圖(全台 ↔ 某一帶):鏡頭留在原來的地點與遠近,只有地形換掉。接著要給新的 blocks */
  setGeo(geo: IslandGeo) {
    if (geo === this.geo) return;
    const k = this.geo.scale / geo.scale;
    for (const c of [this.cam, this.goal]) { c.x *= k; c.y *= k; c.w *= k; }
    this.geo = geo; this.landed = null; this.offshore = null; this.anchor = null; this.fitted = false; this.refit = false; this.home = false;
    this.layBed();
  }
  private layBed() {
    const [x0, y0, x1, y1] = this.geo.box, b = this.bed, c = document.createElement("canvas"), most = this.light ? 1024 : 2048;
    Object.assign(b, { x0: x0 - SHALLOWS, y0: y0 - SHALLOWS, x1: x1 + SHALLOWS, y1: y1 + SHALLOWS });
    const W = b.x1 - b.x0, H = b.y1 - b.y0, fit = most / Math.max(W, H);
    c.width = Math.round(W * fit); c.height = Math.round(H * fit);
    b.map?.dispose();
    b.canvas = c; b.map = new THREE.CanvasTexture(c); b.map.anisotropy = 4;
    this.u.uBed.value = b.map; this.u.uBedAt.value.set(b.x0, b.y0, W, H);
    this.sea.position.set(b.x0 + W / 2, 0, -(b.y0 + H / 2));   // 海面跟著這一帶走,南部才不會看到海的邊緣
  }

  // ── 建場景 ──

  /** 海:淺灘顏色來自海床貼圖(真實海岸線、區界、軌道),波紋與反光即時算 */
  private ocean() {
    const g = new THREE.PlaneGeometry(60000, 60000).rotateX(-Math.PI / 2);
    const m = patch(new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0 }), this.u,
      { head: "varying vec3 vW;", body: "vW = (modelMatrix * vec4(transformed, 1.0)).xyz;" },
      {
        head: `varying vec3 vW; uniform sampler2D uBed; uniform vec4 uBedAt;
          vec2 slope(vec2 p, float t){ float e = 0.35;
            float a = fbm(p + vec2(t*0.32, t*0.21)) + 0.6*fbm(p*2.3 - vec2(t*0.27, -t*0.35));
            float b = fbm(p + vec2(e,0.0) + vec2(t*0.32, t*0.21)) + 0.6*fbm((p+vec2(e,0.0))*2.3 - vec2(t*0.27, -t*0.35));
            float c = fbm(p + vec2(0.0,e) + vec2(t*0.32, t*0.21)) + 0.6*fbm((p+vec2(0.0,e))*2.3 - vec2(t*0.27, -t*0.35));
            return vec2(a-b, a-c)/e; }`,
        color: `vec2 uvB = (vec2(vW.x, -vW.z) - uBedAt.xy) / uBedAt.zw;
          vec3 bed = texture2D(uBed, uvB).rgb * step(0.002, min(min(uvB.x, 1.0-uvB.x), min(uvB.y, 1.0-uvB.y)));   // 先取樣再遮,邊界才不會多一條線
          vec2 wp = vW.xz / (uUnit * 26.0);
          vec4 road = street(vW.xz);
          vec2 sl = slope(wp, uTime) * (1.0 - road.a * 0.8);
          vec3 deepC = vec3(0.004, 0.066, 0.145), midC = vec3(0.010, 0.165, 0.285), shoalC = vec3(0.045, 0.40, 0.48);
          float shoal = clamp(bed.r + (fbm(vW.xz/ (uUnit*40.0))-0.5)*0.12*step(0.02, bed.r), 0.0, 1.0);
          vec3 seaC = mix(deepC, midC, smoothstep(0.0, 0.35, shoal));
          seaC = mix(seaC, shoalC, smoothstep(0.45, 1.0, shoal));
          seaC += (vec3(0.10, 0.20, 0.22) * bed.g * 0.55 + vec3(0.5) * bed.b * 0.28) * smoothstep(0.7, 3.2, uUnit);
          seaC *= 0.93 + 0.16 * clamp(sl.x + sl.y + 0.5, 0.0, 1.0);
          // 島與島之間:退成一層淺水,底下的街道照樣看得到、接得起來;走到街上時幾乎退乾,只留一點水色分得出在島外
          seaC = mix(seaC, road.rgb * mix(vec3(0.50, 0.56, 0.55), vec3(0.30, 0.47, 0.52), uLift), road.a * mix(0.95, 0.86, uLift));
          diffuseColor.rgb = seaC;`,
        normal: `normal = normalize((viewMatrix * vec4(normalize(vec3(sl.x*0.34, 1.0, sl.y*0.34)), 0.0)).xyz);`,
        emissive: `float fres = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 3.0);
          totalEmissiveRadiance += vec3(0.22, 0.42, 0.55) * fres * 0.5;`,
      });
    const mesh = new THREE.Mesh(g, m);
    mesh.receiveShadow = true; mesh.frustumCulled = false;
    return mesh;
  }

  private paintBed(blocks: Block[]) {
    const { canvas: c, map, x0, y1 } = this.bed, g = c.getContext("2d")!, k = c.width / (this.bed.x1 - x0);
    const path = (rings: XY[][], close = true) => {
      g.beginPath();
      for (const r of rings) { r.forEach(([x, y], i) => { const px = (x - x0) * k, py = (y1 - y) * k; if (i) g.lineTo(px, py); else g.moveTo(px, py); }); if (close) g.closePath(); }
    };
    g.globalCompositeOperation = "source-over"; g.fillStyle = "#000"; g.fillRect(0, 0, c.width, c.height);
    g.lineJoin = g.lineCap = "round"; g.globalCompositeOperation = "lighter";
    // R:離岸越近越淺(層層疊出漸層);G:區界;B:軌道
    path(this.geo.land);
    for (const w of [190, 130, 80, 40]) { g.strokeStyle = "rgb(16,0,0)"; g.lineWidth = w * k; g.stroke(); }
    g.fillStyle = "rgb(84,0,0)"; g.fill();
    g.strokeStyle = "rgb(0,150,0)"; g.lineWidth = Math.max(1.4, 9 * k); g.stroke();
    path(blocks.flatMap((b) => b.rings));
    for (const w of [120, 84, 54, 30, 14]) { g.strokeStyle = "rgb(24,0,0)"; g.lineWidth = w * k; g.stroke(); }
    g.fillStyle = "rgb(46,0,0)"; g.fill();
    path(this.geo.rails, false);
    g.strokeStyle = "rgb(0,0,120)"; g.lineWidth = Math.max(1.2, 7 * k); g.stroke();
    map!.needsUpdate = true;
  }

  setBlocks(blocks: Block[]) {
    if (blocks === this.blocks) return;
    const old = new Map(this.blocks.map((b) => [b.key, b.z]));
    this.blocks = blocks; this.hover = null; this.homes = []; this.townMeshes = [];
    for (const b of blocks) b.z = old.get(b.key) ?? 0;
    this.presence = blocks.map(() => 1);
    this.small = [...blocks].map((b) => b.area).sort((a, b) => a - b)[blocks.length >> 1] < 60_000;
    this.world.traverse((o) => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); o.customDepthMaterial?.dispose(); } });
    this.world.clear();
    this.data.dispose();
    // 最後一格是「海平面」:不在任何一座島上的建案站在這裡
    this.table = new Float32Array((blocks.length + 1) * 4);
    this.table[blocks.length * 4 + 1] = 1;
    this.data = new THREE.DataTexture(this.table, blocks.length + 1, 1, THREE.RGBAFormat, THREE.FloatType);
    this.u.uData.value = this.data;
    this.paintBed(blocks);
    this.grove = null;
    this.buildLand(); this.buildRails(); this.buildHomes(); this.buildTown();
    this.plant(blocks, this.light ? 2600 : 6500, 5, 0x51ed, 0.036);
    if (this.landed) this.thicken(blocks.find((b) => b.key === this.landed!.key) ?? null);
  }

  private put(geometry: THREE.BufferGeometry, vertex: { head: string; body: string }, fragment: { head: string; color: string; normal?: string; emissive?: string },
    o: { roughness?: number; cast?: boolean; flat?: boolean } = {}) {
    const material = patch(new THREE.MeshStandardMaterial({ roughness: o.roughness ?? 0.92, flatShading: o.flat ?? true }), this.u, vertex, fragment);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false; mesh.receiveShadow = true;
    if (o.cast !== false) {
      mesh.castShadow = true;
      mesh.customDepthMaterial = patch(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), this.u, vertex);
    }
    this.world.add(mesh);
    return mesh;
  }

  private buildLand() {
    const mesh = new Mesh3(), foam = { pos: [] as number[], dir: [] as number[], index: [] as number[] };
    this.lands = this.blocks.map((b, i) => raise(mesh, foam, b, i));
    this.put(mesh.geometry(), {
      head: `attribute vec4 aLand; attribute float aTier; varying vec4 vLand; varying vec3 vW; varying vec4 vStat;`,
      body: `vec4 st = isle(aLand.x);
        transformed.y = mix(climb(st, aTier - 1.0), climb(st, aTier), aLand.y) * uExag + aLand.z * uLift - (1.0 - st.y) * (4.0 + st.x * uExag);
        vLand = vec4(aTier, aLand.y, worth(st, aTier), aLand.w); vW = transformed; vStat = st;`,
    }, {
      head: `varying vec4 vLand; varying vec3 vW; varying vec4 vStat; uniform float uCeiling;
        float budgeted(float e){ return step(e, uCeiling + 0.001); }
        vec3 cover(float e){ if (e < 0.5) return ${vec3(SAND)};
          float room = (uCeiling - e) / uCeiling;
          return mix(${ramp(ROCK, "e")}, ${ramp(GREEN, "room")}, budgeted(e)); }`,
      color: `float grain = fbm(vW.xz * 0.11 + vW.y * 0.05), fine = fbm(vec2(vW.x + vW.z, vW.y * 2.4) * 0.35);
        float e = vLand.z, green = budgeted(e) * step(0.5, e);
        vec3 land = cover(e), col;
        if (vLand.w > 0.5) {
          float patchy = smoothstep(0.32, 0.72, fbm(vW.xz * 0.035 + 11.0));
          col = land * mix(0.86, 1.12, grain) * mix(0.95, 1.05, patchy);
          col = mix(col, land * 0.72, smoothstep(0.62, 0.8, fbm(vW.xz * 0.45)) * 0.3 * green);
        } else {
          vec3 rock = mix(land * vec3(0.74, 0.68, 0.64), ${vec3([176, 130, 86])}, green) * mix(0.78, 1.16, fine);
          // 綠地的邊緣垂下一圈草皮
          rock = mix(rock, land * 0.84, green * smoothstep(0.55, 0.9, vLand.y + (vnoise(vec2((vW.x - vW.z) * 0.22, 3.0)) - 0.5) * 0.3));
          // 水線:沙灘與濕痕
          float shore = step(vLand.x, 1.5);
          float beach = shore * smoothstep(max(2.4, uUnit * 2.6), 0.0, vW.y);
          rock = mix(rock, vec3(0.70, 0.57, 0.34) * mix(0.86, 1.1, grain), beach);
          rock *= mix(1.0, 0.62, shore * smoothstep(max(0.7, uUnit * 0.9), 0.0, vW.y));
          col = rock;
        }
        col += vStat.w * vec3(0.10, 0.08, 0.02);
        vec4 road = street(vW.xz);
        // 併平的梯田坡面跟平台蓋同一層街道,才看不出原本的階線
        col = mix(col, road.rgb * vec3(0.60, 0.59, 0.56), road.a * (vLand.w > 0.5 || vLand.x > 1.5 ? 1.0 : 1.0 - uLift));
        diffuseColor.rgb = col;`,
      // 壓平之後連崖壁的稜角也抹掉,街道上才不會有一條條摺痕
      normal: `normal = normalize(mix(normal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz), (1.0 - uLift) * road.a));`,
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(foam.pos, 3));
    g.setAttribute("aFoam", new THREE.Float32BufferAttribute(foam.dir, 4));
    g.setIndex(foam.index);
    const waves = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: this.u, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: `${TABLE} attribute vec4 aFoam; varying vec3 vF; varying float vE; varying float vShow;
        void main(){ vShow = isle(aFoam.w).y; float w = clamp(uUnit * 9.0, 5.0 * uLift, 46.0); vec3 p = position + vec3(aFoam.x, 0.0, aFoam.y) * aFoam.z * w;
          vF = p; vE = aFoam.z; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
      fragmentShader: `uniform float uTime; uniform float uUnit; varying vec3 vF; varying float vE; varying float vShow; ${NOISE}
        void main(){ float n = fbm(vF.xz / (uUnit * 11.0) + uTime * 0.05), w = vE + (n - 0.5) * 0.34;
          float edge = smoothstep(0.30, 0.05, w);
          float swell = smoothstep(0.16, 0.0, abs(fract(w * 1.7 - uTime * 0.16) - 0.5) - 0.02) * smoothstep(1.0, 0.25, w) * 0.55;
          float a = clamp(edge * 0.95 + swell * step(0.42, n + 0.15), 0.0, 1.0) * smoothstep(1.0, 0.8, vE) * vShow;
          gl_FragColor = vec4(vec3(0.93, 0.98, 1.0), a); }`,
    }));
    waves.frustumCulled = false; waves.renderOrder = 1;
    this.world.add(waves);
  }

  /** 島上的軌道是貼著地面的帶子,車站是白色圓台 */
  private buildRails() {
    const pos: number[] = [], rail: number[] = [], tier: number[] = [], index: number[] = [];
    const strip = (l: XY[], id: number, wide: number, lift: number) => {
      const start = pos.length / 3;
      l.forEach((p, i) => {
        const a = l[Math.max(0, i - 1)], b = l[Math.min(l.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1;
        const level = this.tierAt(id, p);
        for (const side of [1, -1]) { tier.push(level); pos.push(p[0], lift, -p[1]); rail.push((-dy / d) * side * wide, (-dx / d) * side * wide, id, lift > 3.4 ? 1 : 0); }
        if (i) { const q = start + i * 2; index.push(q - 2, q - 1, q + 1, q - 2, q + 1, q); }
      });
    };
    this.blocks.forEach((b, id) => { for (const l of b.rails) if (l.length > 1) { strip(l, id, 1.7, 3.1); strip(l, id, 0.8, 3.6); } });
    if (index.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute("aRail", new THREE.Float32BufferAttribute(rail, 4));
      g.setAttribute("aTier", new THREE.Float32BufferAttribute(tier, 1));
      g.setIndex(index);
      const m = this.put(g, {
        head: "attribute vec4 aRail; attribute float aTier; varying float vCore;",
        body: `vec4 st = isle(aRail.z); transformed.xz += aRail.xy * max(1.0, uUnit * 1.15) * st.y * (1.0 - uStreet) * uClose;
          transformed.y = climb(st, aTier) * uExag + position.y * (1.0 + uUnit * 0.12) * (1.0 - uStreet); vCore = aRail.w;`,
      }, { head: "varying float vCore;", color: "diffuseColor.rgb = mix(vec3(0.86, 0.88, 0.88), vec3(0.035, 0.075, 0.11), vCore);" }, { cast: false, flat: false });
      (m.material as THREE.Material).side = THREE.DoubleSide;
    }
    const stops = this.blocks.flatMap((b, id) => b.stations.map((s) => ({ id, at: s.at, open: s.open })));
    if (stops.length) {
      const g = new THREE.InstancedBufferGeometry().copy(new THREE.CylinderGeometry(1, 1.12, 1, 20) as unknown as THREE.InstancedBufferGeometry);
      g.instanceCount = stops.length;
      g.setAttribute("aStop", new THREE.InstancedBufferAttribute(new Float32Array(stops.flatMap((s) => [s.at[0], -s.at[1], s.id, s.open ? 1 : 0])), 4));
      g.setAttribute("aTier", new THREE.InstancedBufferAttribute(new Float32Array(stops.map((s) => this.tierAt(s.id, s.at))), 1));
      this.put(g, {
        head: "attribute vec4 aStop; attribute float aTier; varying vec3 vP; varying float vOpen;",
        body: `vec4 st = isle(aStop.z); float r = max(2.6, uUnit * 3.6) * st.y * (1.0 - uStreet) * uClose; vP = position; vOpen = aStop.w;
          transformed = vec3(aStop.x + position.x * r, climb(st, aTier) * uExag + 3.0 * (1.0 - uStreet) + (position.y + 0.5) * r * 0.42, aStop.y + position.z * r);`,
      }, { head: "varying vec3 vP; varying float vOpen;", color: "float rr = length(vP.xz); diffuseColor.rgb = mix(mix(vec3(0.35,0.42,0.46), vec3(0.03,0.07,0.10), vOpen), vec3(0.95), step(rr, 0.70) * step(0.49, vP.y));" }, { roughness: 0.6 });
    }
  }

  /** 島上的示意房子:近一年成交夠多的建案,散開擺放才不會疊在一起 */
  private buildHomes() {
    this.homes = this.blocks.flatMap((block, id) => block.projects.flatMap((p, i): Home[] => { const at = block.plots[i]; return !at ? [] : [{
      project: p, key: refKey(p), block, id, at, tier: this.tierAt(id, at),
      price: p.price, deals: p.deals, fresh: true, text: `${p.price}`, tone: "plain",
    }]; }));
    this.raiseHomes(this.homes, false);
  }

  /** 島上某一點站在第幾階 */
  private tierAt(id: number, p: XY) {
    const land = this.lands[id]?.find((l) => inRing(p[0], p[1], l.shore));
    return land?.terrain.tierAt(p) ?? 1;
  }
  /** 跟 shader 的 climb 同一套:第 tier 階現在多高 */
  private climb(b: Block | null, tier: number) {
    const z = b?.z ?? 0, low = Math.min(tier * TIER * RISE, z);
    return low + (Math.min(z, FLAT) - low) * this.u.uStreet.value;
  }

  setStops(stops: Stop[]) { this.stops = stops; }

  /** 街道上的房子:每個有座標的建案,站在真正的位置 */
  setTown(houses: TownHouse[]) {
    if (houses === this.houses) return;
    this.houses = houses;
    if (this.blocks.length) this.buildTown();
  }
  private buildTown() {
    for (const m of this.townMeshes) {
      this.world.remove(m); m.geometry.dispose(); (m.material as THREE.Material).dispose(); m.customDepthMaterial?.dispose();
    }
    const sea = this.blocks.length;
    this.town = this.houses.map((p): Home => {
      const id = this.blocks.findIndex((b) => p.at[0] >= b.box[0] && p.at[0] <= b.box[2] && p.at[1] >= b.box[1] && p.at[1] <= b.box[3] && onLand(p.at, b.rings));
      return {
        project: p, key: refKey(p), block: this.blocks[id] ?? null, id: id < 0 ? sea : id, at: p.at, tier: id < 0 ? 1 : this.tierAt(id, p.at), price: p.price, deals: p.deals, fresh: p.fresh, text: p.text, tone: p.tone,
      };
    });
    this.townMeshes = this.raiseHomes(this.town, true);
  }

  /** 每個建案一棟,全部同一個模型、同樣大小、同樣顏色:價格是地形在講,房子只表示這裡有一個建案 */
  private raiseHomes(homes: Home[], street: boolean): THREE.Mesh[] {
    if (!homes.length) return [];
    const instance = (base: THREE.BufferGeometry) => {
      const g = new THREE.InstancedBufferGeometry().copy(base as unknown as THREE.InstancedBufferGeometry);
      g.instanceCount = homes.length;
      g.setAttribute("aAt", new THREE.InstancedBufferAttribute(new Float32Array(homes.flatMap((h, i) => [h.at[0], -h.at[1], h.id, i])), 4));
      g.setAttribute("aTier", new THREE.InstancedBufferAttribute(new Float32Array(homes.map((h) => h.tier)), 1));
      return g;
    };
    const f = (v: number) => v.toFixed(3), size = `vec3(${f(HOUSE.w)}, ${f(HOUSE.h)}, ${f(HOUSE.d)})`;
    // 街道浮現時,示意位置的房子收起、真正位置的長出來
    const wide = street ? `max(${f(LOT)}, uUnit * ${f(LOT_PX)}) * uStreet` : `uUnit * uHouse * (1.0 - uStreet) * uClose`;
    const head = "attribute vec4 aAt; attribute float aTier; varying vec3 vL; varying vec3 vN; varying float vHome;";
    const stand = `vec4 st = isle(aAt.z); float wide = ${wide} * st.y; vN = normal; vHome = aAt.w;
      const float cs = ${f(Math.cos(HOUSE.turn))}, sn = ${f(Math.sin(HOUSE.turn))}; vec3 lp = vL * wide; lp.xz = mat2(cs, sn, -sn, cs) * lp.xz;
      transformed = vec3(aAt.x, climb(st, aTier) * uExag + 1.6 * uLift, aAt.y) + lp;`;
    const vary = "varying vec3 vL; varying vec3 vN; varying float vHome; uniform float uMarked; uniform float uLit;";
    const picked = "max(step(abs(vHome - uMarked), 0.5), step(abs(vHome - uLit), 0.5) * 0.65)";

    const walls = this.put(instance(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)), { head, body: `vL = position * ${size}; ${stand}` }, {
      head: vary,
      color: `vec3 wall = mix(vec3(0.90, 0.88, 0.82), vec3(1.0, 0.72, 0.16), ${picked}), body = wall;
        if (abs(vN.y) < 0.5) {
          float side = step(0.5, abs(vN.x)), s = mix(vL.x / ${f(HOUSE.w)}, vL.z / ${f(HOUSE.d)}, side) + 0.5;
          vec2 cell = vec2(s * 3.0, vL.y / ${f(HOUSE.storey)}), q = fract(cell);
          float soft = clamp(1.5 - max(fwidth(cell.x), fwidth(cell.y)) * 2.2, 0.0, 1.0);
          float glass = step(0.2, q.x) * step(q.x, 0.8) * step(0.28, q.y) * step(q.y, 0.78);
          body = mix(wall, mix(wall * 0.52, mix(vec3(0.05, 0.14, 0.21), vec3(0.16, 0.34, 0.44), q.y), soft), mix(0.3, glass, soft));
          body *= mix(0.78, 1.0, smoothstep(0.0, 0.3, vL.y));
        }
        diffuseColor.rgb = body;`,
    }, { roughness: 0.72, flat: false });
    const roofs = this.put(instance(new THREE.ConeGeometry(0.7072, 1, 4, 1).rotateY(Math.PI / 4).translate(0, 0.5, 0)), {
      head, body: `vL = position * vec3(${f(HOUSE.w * 1.2)}, ${f(HOUSE.roof)}, ${f(HOUSE.d * 1.2)}) + vec3(0.0, ${f(HOUSE.h)}, 0.0); ${stand}`,
    }, { head: vary, color: "diffuseColor.rgb = vec3(0.72, 0.10, 0.05) * (0.86 + 0.2 * step(0.5, fract((vL.y - 0.96) * 14.0)));" }, { roughness: 0.8 });
    return [walls, roofs];
  }

  /** 樹:只長在預算以下的綠地,離上限越遠越密;岩石上只剩零星幾棵,雪線以上沒有 */
  private grove: THREE.Mesh | null = null;
  private plant(blocks: Block[], budget: number, least: number, seed: number, girth: number) {
    const trees: number[] = [], kinds: number[] = [];
    const total = blocks.reduce((s, b) => s + b.area, 0);
    blocks.forEach((b) => {
      const id = this.blocks.indexOf(b);
      const next = random(hash(b.key) ^ seed), want = Math.max(least, Math.round((b.area / total) * budget));
      const tall = Math.max(2.4, Math.min(16, Math.sqrt(b.area) * girth));
      for (let i = 0, tries = 0; i < want && tries < want * 5; tries++) {
        const x = b.box[0] + next() * (b.box[2] - b.box[0]), y = b.box[1] + next() * (b.box[3] - b.box[1]);
        if (!onLand([x, y], b.rings) || !onLand([x + tall, y], b.rings) || !onLand([x - tall, y], b.rings) || !onLand([x, y - tall], b.rings) || !onLand([x, y + tall], b.rings)) continue;
        if (b.plots.some((p) => p != null && Math.hypot(p[0] - x, p[1] - y) < Math.max(3.6, b.gap * 0.7) * 0.8)) continue;
        // 成叢:用低頻雜訊決定哪裡長得密
        if (Math.sin(x * 0.05 + id) * Math.cos(y * 0.043 + id * 2.1) + next() * 1.3 < 0.25) continue;
        trees.push(x, -y, id, tall * (0.65 + next() * 0.8)); kinds.push(next(), next(), this.tierAt(id, [x, y])); i++;
      }
    });
    if (!trees.length) return null;
    const crown = (r: number, h: number, y: number) => new THREE.ConeGeometry(r, h, 6, 1).translate(0, y, 0);
    const parts = [crown(0.42, 0.62, 0.52), crown(0.31, 0.5, 0.82), new THREE.CylinderGeometry(0.06, 0.08, 0.28, 5).translate(0, 0.12, 0)].map((g) => g.toNonIndexed());
    const base = new THREE.BufferGeometry();
    base.setAttribute("position", new THREE.Float32BufferAttribute(parts.flatMap((g) => [...g.getAttribute("position").array]), 3));
    base.setAttribute("normal", new THREE.Float32BufferAttribute(parts.flatMap((g) => [...g.getAttribute("normal").array]), 3));
    const g = new THREE.InstancedBufferGeometry().copy(base as unknown as THREE.InstancedBufferGeometry);
    g.instanceCount = trees.length / 4;
    g.setAttribute("aTree", new THREE.InstancedBufferAttribute(new Float32Array(trees), 4));
    g.setAttribute("aKind", new THREE.InstancedBufferAttribute(new Float32Array(kinds), 3));
    return this.put(g, {
      head: "attribute vec4 aTree; attribute vec3 aKind; varying float vY; varying float vK; varying float vLush;",
      body: `vec4 st = isle(aTree.z); float e = worth(st, aKind.z);
        float lush = e < 0.5 ? 0.16 : e <= uCeiling + 0.001 ? min(1.0, 0.5 + (uCeiling - e) / uCeiling * 0.9) : e < 130.0 ? 0.08 : 0.0; vLush = lush; vK = aKind.y; vY = position.y;
        float s = aTree.w * st.y * smoothstep(0.0, 0.12, lush - aKind.x * 0.98) * (1.0 - uStreet);
        transformed = vec3(aTree.x + position.x * s, climb(st, aKind.z) * uExag + 1.6 * uLift + position.y * s * (1.0 + aKind.y * 0.4), aTree.y + position.z * s);`,
    }, {
      head: "varying float vY; varying float vK; varying float vLush;",
      color: `vec3 leaf = mix(vec3(0.045, 0.19, 0.075), vec3(0.17, 0.34, 0.08), vK); leaf = mix(leaf, vec3(0.42, 0.36, 0.08), step(0.93, vK));
        leaf = mix(vec3(0.16, 0.23, 0.20), leaf, smoothstep(0.15, 0.6, vLush));
        diffuseColor.rgb = vY < 0.2 ? vec3(0.20, 0.12, 0.07) : leaf * (0.72 + vY * 0.42);`,
    });
  }

  /** 登上的島另外種一片密林,近看才有質感;離島就拆掉 */
  private thicken(b: Block | null) {
    if (this.grove) {
      this.world.remove(this.grove); this.grove.geometry.dispose();
      (this.grove.material as THREE.Material).dispose(); this.grove.customDepthMaterial?.dispose();
    }
    const many = this.light ? 260 : 620;
    this.grove = b && this.plant([b], many, many, 0x9e37, 0.042);
  }

  /** 每座島目前的高度與單價寫進貼圖 */
  private fillTable(input: SceneInput) {
    this.blocks.forEach((b, i) => {
      const lit = this.hover && "area" in this.hover && this.hover.area === b.key && b !== this.landed;
      this.table.set([b.z, this.presence[i], b.price ?? 0, lit ? 1 : 0], i * 4);
    });
    this.data.needsUpdate = true;
    this.u.uCeiling.value = priceCeiling(input.budget, input.ping);
    const shown = this.shown, find = (p: ProjectRef | null | undefined) => (p ? shown.findIndex((h) => h.key === refKey(p)) : -1);
    this.u.uMarked.value = find(input.marked);
    this.u.uLit.value = find(this.hover && "project" in this.hover ? this.hover.project : null);
  }

  // ── 鏡頭 ──

  resize(w: number, h: number, dpr: number) {
    if (w === this.size.w && h === this.size.h && dpr === this.renderer.getPixelRatio()) return;
    const was = this.size.w ? this.reach : 0;
    this.size = { w, h };
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    if (this.start) { this.jump(this.start); return; }
    if (this.fitted) this.refit = true;
    else if (was && !this.home && zoomOf(this.goal.w / was) > STREET_FADE[0]) {   // 看街道(或正要飛過去)時欄位開合,只多看或少看一點,比例尺不變
      const same = this.reach / was; this.cam.w *= same; this.goal.w *= same;
    }
  }
  /** 畫面的「一個寬度」有幾 px。直式手機取折衷:全部塞進去會太小,只看高度又太大 */
  private get reach() { return Math.max(this.size.w, Math.min(this.size.h * 1.15, this.size.w * 1.45)); }
  /** 右邊或底下被面板蓋住多少 px:鏡頭的中心改對準沒被蓋住的那一塊 */
  setPad(pad: { right: number; bottom: number }) {
    if (pad.right === this.padTo.right && pad.bottom === this.padTo.bottom) return;
    this.padTo = pad;
    if (this.fitted) this.refit = true;
  }
  private pad = { right: 0, bottom: 0 };
  private padTo = { right: 0, bottom: 0 };
  private get shift(): XY { return [this.pad.right / 2, this.pad.bottom / 2 - this.size.h * 0.06]; }   // 中心略往下,上方留給高的島
  /** 整片海:有標價的島剛好都入鏡 */
  private seaView(some = this.blocks): Camera {
    const priced = some.filter((b) => b.price != null);
    return this.wholeBox((priced.length ? priced : some).map((b) => b.box));
  }
  private wholeBox(all: IslandGeo["box"][]): Camera {
    const x0 = Math.min(...all.map((b) => b[0])), y0 = Math.min(...all.map((b) => b[1])), x1 = Math.max(...all.map((b) => b[2])), y1 = Math.max(...all.map((b) => b[3]));
    const W = this.size.w - this.padTo.right, H = this.size.h - this.padTo.bottom;
    const wide = (x1 - x0) / (W * 0.95), high = ((y1 - y0) * 0.8) / (H * 0.74);
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 - (y1 - y0) * 0.05, w: this.reach * Math.max(high, wide) };
  }
  /** 最遠看到哪裡。一帶的圖要比整片陸地再遠一點才算縮到底,跟「放大到剛好裝滿就換進來」拉開,才不會兩張圖來回跳 */
  private get ceil() { return this.blocks.length ? Math.max(this.seaView().w * 1.15, this.streets ? 3000 : 0, this.streets && this.geo.scale === 1 ? this.wholeBox([this.geo.box]).w * 1.15 : 0) : Infinity; }
  private get floor() { return this.geo.scale > 1 ? 160 : this.streets ? this.widthAt(MAX_ZOOM) : this.landed ? 60 : 160; }
  /** 畫面寬 w 相當於一般網路地圖的第幾級 */
  private zoomAt(w: number) { return this.size.w ? zoomOf((w * this.geo.scale) / this.reach) : 0; }
  private widthAt(zoom: number) { return (this.reach * unitAt(zoom)) / this.geo.scale; }
  /** 現在畫面上用的是哪一批房子 */
  private get shown() { return this.u.uStreet.value > 0.5 ? this.town : this.homes; }

  /** 直接出現在某個地方(從網址還原);畫布還沒有尺寸就先記著 */
  jump(at: { lng: number; lat: number; zoom: number }) {
    this.start = at;
    if (!this.size.w) return;
    this.start = null;
    const [x, y] = toXY(at.lng, at.lat), k = this.geo.scale;
    this.fly({ x: x / k, y: y / k, w: this.widthAt(at.zoom) });
    this.cam = { ...this.goal };
  }
  /** 飛到某個地點上空 */
  approach(at: XY, zoom: number) { const k = this.geo.scale; this.fly({ x: at[0] / k, y: at[1] / k, w: this.widthAt(Math.max(zoom, this.zoomAt(this.goal.w))) }); }
  /** 把某幾座島(一個縣市)收進畫面 */
  frame(show: (b: Block) => boolean) {
    const some = this.blocks.filter(show);
    if (some.length) this.fly(this.seaView(some));
  }
  /** 退到看得見整張圖 */
  overview() { this.landed = null; this.offshore = null; this.anchor = null; this.fitted = false; this.refit = false; this.home = true; this.thicken(null); }

  fly(view: Camera) {
    this.anchor = null; this.fitted = false; this.refit = false; this.home = false;
    this.goal = {
      x: Math.max(this.geo.box[0], Math.min(this.geo.box[2], view.x)), y: Math.max(this.geo.box[1], Math.min(this.geo.box[3], view.y)),
      w: Math.max(this.floor, Math.min(this.ceil, view.w)),
    };
  }
  /** 登島:拉近到整座島;傳 null 離島,回到原本的海面 */
  visit(b: Block | null) {
    if (b?.key === this.landed?.key) { this.landed = b; return; }
    if (b) {
      const street = this.zoomAt(this.goal.w) >= STREET_ZOOM;
      this.offshore ??= street ? { x: b.cx, y: b.cy, w: OFFING } : this.home ? "home" : { ...this.goal };
      this.landed = b; this.refit = true; this.thicken(b);
      return;
    }
    this.leave();
  }
  /** 離島或離開街道,退回看得到一整片海的高度 */
  leave() {
    this.landed = null; this.turnTo = 0; this.thicken(null);
    if (this.offshore === "home") this.home = true;
    else this.fly(this.offshore ?? (this.cam.w < OFFING ? { x: this.cam.x, y: this.cam.y, w: OFFING } : this.goal));
    this.offshore = null;
  }
  private fitWidth(b: Block) {
    const W = this.size.w - this.padTo.right, H = this.size.h - this.padTo.bottom;
    return this.reach / Math.min((W * 0.8) / (b.box[2] - b.box[0]), (H * 0.66) / ((b.box[3] - b.box[1]) * 0.66));
  }
  private fitLanded() {
    const b = this.landed!;
    this.fly({ x: (b.box[0] + b.box[2]) / 2, y: (b.box[1] + b.box[3]) / 2, w: this.fitWidth(b) });
    this.fitted = true;
  }

  /** 鏡頭停下來了:走到哪座島就算登上哪座島,退得夠遠就算回到海上。回報給版面 */
  settle(): View {
    const zoom = this.zoomAt(this.cam.w), here: XY = [this.cam.x, this.cam.y];
    if (this.streets && !this.fitted) {
      const inside = (b: Block) => here[0] >= b.box[0] && here[0] <= b.box[2] && here[1] >= b.box[1] && here[1] <= b.box[3] && onLand(here, b.rings);
      if (zoom >= STREET_ZOOM && !(this.landed && inside(this.landed))) {
        const b = this.blocks.find(inside);
        if (b) { this.offshore ??= { x: b.cx, y: b.cy, w: OFFING }; this.landed = b; this.thicken(b); }
      } else if (this.landed && zoom < STREET_FADE[0] && this.cam.w > this.fitWidth(this.landed) * 2) {
        this.landed = null; this.offshore = null; this.thicken(null);
      }
    }
    const W = this.size.w - this.pad.right, H = this.size.h - this.pad.bottom;   // 只算沒被面板蓋住的地方
    const corners = [[0, 0], [W, 0], [0, H], [W, H]].map(([px, py]) => { const [gx, gy] = this.ground(px, py, this.cam.w); return toLngLat(here[0] + gx, here[1] + gy); });
    const lngs = corners.map((c) => c[0]), lats = corners.map((c) => c[1]), [lng, lat] = toLngLat(...here);
    return { lng, lat, zoom, bounds: [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)], streets: this.streets != null && zoom >= STREET_ZOOM, area: this.landed?.key ?? null, ...this.crossing(here) };
  }
  /** 縮放到該換一張圖了嗎:全台圖上某一帶已經佔滿畫面 → 換進那一帶;在一帶裡縮到底 → 換回全台 */
  private crossing([x, y]: XY): Pick<View, "into" | "out"> {
    if (this.geo.scale === 1) return { into: null, out: this.streets != null && !this.home && !this.landed && this.cam.w >= this.ceil * 0.97 };
    const gap = (b: Block) => Math.hypot(Math.max(b.box[0] - x, 0, x - b.box[2]), Math.max(b.box[1] - y, 0, y - b.box[3]));
    const nearest = this.blocks.reduce<Block | null>((a, b) => (!a || gap(b) < gap(a) || (gap(b) === gap(a) && b.area < a.area) ? b : a), null);
    const map = nearest && cityByName(nearest.city)?.map;
    if (!map) return { into: null, out: false };
    return { into: this.cam.w <= this.wholeBox(this.blocks.filter((b) => cityByName(b.city)?.map === map).map((b) => b.box)).w * 0.9 ? map : null, out: false };
  }
  get streetStatus(): StreetStatus { return this.streets?.status ?? "off"; }

  /** 畫面寬 w 時的俯角:越近越平視,看得到房子的立面 */
  private pitchAt(w: number) {
    const p = 0.93 - Math.max(0, Math.min(1, Math.log(4200 / w) / Math.log(4200 / 260))) * 0.27;
    // 看街道時再抬高一點,路名才不會被壓扁
    return this.streets ? p + (1 - p) * smooth(STREET_FADE[1], 16.5, this.zoomAt(w)) : p;
  }
  /** 螢幕上的點落在海平面的哪裡(相對鏡頭中心) */
  private ground(px: number, py: number, w: number): XY {
    const { w: W, h: H } = this.size, p = this.pitchAt(w), a = this.azimuth, tan = Math.tan((FOV * Math.PI) / 360);
    const far = ((H * w) / this.reach) / 2 / tan;
    const [sx, sy] = this.shift;
    const nx = (((px + sx) / W) * 2 - 1) * (W / H) * tan, ny = (1 - ((py + sy) / H) * 2) * tan;
    // 沿視線往下走到 y=0:右方向 r、前方向 f(地面分量)
    const down = Math.sin(p) - ny * Math.cos(p), t = (far * Math.sin(p)) / Math.max(0.12, down);
    const right = nx * t, ahead = (Math.cos(p) + ny * Math.sin(p)) * t - far * Math.cos(p);
    return [right * Math.cos(a) - ahead * Math.sin(a), right * Math.sin(a) + ahead * Math.cos(a)];
  }
  private anchor: { px: number; py: number; at: XY } | null = null;
  zoom(factor: number, px = this.size.w / 2 - this.shift[0], py = this.size.h / 2 - this.shift[1]) {
    const [gx, gy] = this.ground(px, py, this.cam.w);
    this.anchor = { px, py, at: [this.cam.x + gx, this.cam.y + gy] };   // 游標底下的地點全程留在原處
    this.fitted = false; this.refit = false; this.home = false;
    this.goal.w = Math.max(this.floor, Math.min(this.ceil, this.goal.w * factor));
  }
  pan(px: number, py: number, dx: number, dy: number) {
    const a = this.ground(px, py, this.cam.w), b = this.ground(px + dx, py + dy, this.cam.w), w = this.goal.w;
    this.fly({ x: this.cam.x + a[0] - b[0], y: this.cam.y + a[1] - b[1], w });
    this.cam.x = this.goal.x; this.cam.y = this.goal.y;
  }
  turn(by: number) { this.turnTo += by; }

  /** 往目標走一步;回傳還有沒有在動。dt=Infinity 直接到位(減少動態效果) */
  step(dt: number, input: SceneInput): boolean {
    if (this.refit) this.fitLanded();
    if (this.home && this.size.w && this.blocks.length) {
      this.anchor = null; this.goal = this.seaView();
    }
    if (!this.goal.w) return true;                          // 島還沒到齊,不知道要看哪裡
    if (!this.cam.w) this.cam = { ...this.goal };           // 第一次有目標:直接從那裡開場(整片海,或網址指定的那座島)
    const ease = (ms: number) => (Number.isFinite(dt) ? 1 - Math.exp(-dt / ms) : 1);
    const k = ease(150), kc = ease(190);
    let moving = false;
    const street = this.streets != null && this.zoomAt(this.goal.w) >= STREET_ZOOM;
    this.blocks.forEach((b, i) => {
      const t = targetHeight(b, input);
      b.z += (t - b.z) * k;
      if (Math.abs(t - b.z) > 0.08) moving = true; else b.z = t;
      // 登島後其他島先沉下去,看街道時再浮回來:路是連著的,隔壁的建案也要看得到
      const show = !this.landed || b.key === this.landed.key || street ? 1 : 0;
      this.presence[i] += (show - this.presence[i]) * k;
      if (Math.abs(show - this.presence[i]) > 0.01) moving = true; else this.presence[i] = show;
    });
    // 縮放用等比例逼近,遠近都一樣順
    this.cam.w *= Math.pow(this.goal.w / this.cam.w, this.anchor ? ease(90) : kc);
    if (Math.abs(this.goal.w / this.cam.w - 1) > 0.002) moving = true; else this.cam.w = this.goal.w;
    if (this.anchor) {
      const { px, py, at } = this.anchor, [gx, gy] = this.ground(px, py, this.cam.w);
      this.goal.x = this.cam.x = Math.max(this.geo.box[0], Math.min(this.geo.box[2], at[0] - gx));
      this.goal.y = this.cam.y = Math.max(this.geo.box[1], Math.min(this.geo.box[3], at[1] - gy));
      if (!moving) this.anchor = null;
    }
    const near = this.goal.w / 5000;
    for (const c of ["x", "y"] as const) {
      this.cam[c] += (this.goal[c] - this.cam[c]) * kc;
      if (Math.abs(this.goal[c] - this.cam[c]) > near) moving = true; else this.cam[c] = this.goal[c];
    }
    for (const side of ["right", "bottom"] as const) {
      this.pad[side] += (this.padTo[side] - this.pad[side]) * kc;
      if (Math.abs(this.padTo[side] - this.pad[side]) > 0.5) moving = true; else this.pad[side] = this.padTo[side];
    }
    this.azimuth += (this.turnTo - this.azimuth) * kc;
    if (Math.abs(this.turnTo - this.azimuth) > 0.002) moving = true; else this.azimuth = this.turnTo;
    return moving;
  }

  private aim() {
    const { w: W, h: H } = this.size, unit = this.cam.w / this.reach, s = 1 / unit;
    this.pitch = this.pitchAt(this.cam.w);
    const k = s / REF_SCALE, rise = Math.pow(k, k < 1 ? 0.6 : this.landed ? 0.2 : 0.1);
    const zoom = this.streets ? zoomOf(unit) : 0, flat = smooth(...FLATTEN, zoom);
    this.u.uStreet.value = this.streets ? smooth(...STREET_FADE, zoom) : 0;
    this.u.uLift.value = 1 - flat * 0.97;
    this.u.uUnit.value = unit;
    // 軌道、車站、房子靠近了才出現;登島時(其他島正沉下去)一定要看得到
    const ashore = this.landed ? 1 - (this.presence[this.blocks.findIndex((b) => b.key !== this.landed!.key)] ?? 0) : 0;
    this.u.uClose.value = Math.max(ashore, 1 - smooth(2, 3.2, unit));
    this.u.uHouse.value = Math.max(housePx(unit), 15 * ashore) * (this.streets ? 1 : 1.5);   // 建案頁的島比較小張,房子放大一點
    // 島很小的時候(生活圈)整體壓矮,不然窄窄一塊拉高就成了石柱;靠近了再恢復
    const squat = this.small ? 1 - 0.5 * smooth(0.8, 3, unit) : 1;
    this.u.uExag.value = ((rise * unit) / Math.cos(this.pitch)) * (1 - flat * 0.9) * squat;
    const far = (H * unit) / 2 / Math.tan((FOV * Math.PI) / 360), a = this.azimuth, p = this.pitch;
    const cx = this.cam.x, cz = -this.cam.y, c = this.camera;
    c.aspect = W / H; c.near = far * 0.05; c.far = far * 6;
    c.position.set(cx + Math.sin(a) * Math.cos(p) * far, Math.sin(p) * far, cz + Math.cos(a) * Math.cos(p) * far);
    c.lookAt(cx, 0, cz);
    c.setViewOffset(W, H, ...this.shift, W, H);
    c.updateMatrixWorld();
    const span = this.cam.w * 0.82, cam = this.sun.shadow.camera;
    this.sun.target.position.set(cx, 0, cz);
    this.sun.position.set(cx - 0.62 * span * 2, 0.98 * span * 2, cz + 0.42 * span * 2);
    cam.left = cam.bottom = -span; cam.right = cam.top = span; cam.near = span * 0.1; cam.far = span * 5;
    cam.updateProjectionMatrix();
    this.sun.shadow.normalBias = unit * 0.7;
  }

  private at(x: number, y: number, z: number): { x: number; y: number; depth: number } {
    const v = new THREE.Vector3(x, z, -y).project(this.camera);
    return { x: ((v.x + 1) / 2) * this.size.w, y: ((1 - v.y) / 2) * this.size.h, depth: v.z };
  }

  /** 鏡頭最後一次移動的時間 */
  movedAt = 0;
  private pose = "";
  /** 看得到的地面(以鏡頭方向為準的長方形),拿去畫街道 */
  private shot(): Shot {
    const { w: W, h: H } = this.size, unit = this.cam.w / this.reach, a = this.azimuth, c = Math.cos(a), s = Math.sin(a);
    const seen = [[0, 0], [W, 0], [0, H], [W, H]].map(([px, py]) => { const [x, y] = this.ground(px, py, this.cam.w); return [x * c + y * s, y * c - x * s]; });
    const right = Math.max(...seen.map((p) => Math.abs(p[0]))), near = Math.min(...seen.map((p) => p[1])), far = Math.max(...seen.map((p) => p[1])), mid = (near + far) / 2;
    return { x: this.cam.x - mid * s, y: this.cam.y + mid * c, unit, turn: a, w: (right * 2) / unit, h: (far - near) / unit };
  }

  /** still=true 只讓海浪動,地形、陰影、標籤都不重算 */
  render(now: number, input: SceneInput, still: boolean) {
    if (!this.size.w || !this.size.h) return;
    this.u.uTime.value = (now / 1000) % 3600;
    if (!still) {
      this.aim();
      const pose = [this.cam.x, this.cam.y, this.cam.w, this.azimuth, this.size.w, this.size.h, this.pad.right, this.pad.bottom].join();
      if (pose !== this.pose) { this.pose = pose; this.movedAt = now; }
      if (this.streets && this.u.uStreet.value > 0) this.streets.want(this.shot(), now - this.movedAt > 90, now);
      this.fillTable(input);
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.renderer.render(this.scene, this.camera);
    if (!still) this.label(input);
  }

  // ── 點擊 ──

  hit(px: number, py: number): Hit | null {
    const tag = this.tags.find((t) => within(px, py, t.rect, 4));
    if (tag) return tag.hit;
    const door = this.doors.filter((d) => within(px, py, d.rect, 3)).sort((a, b) => a.depth - b.depth)[0];
    if (door) return door.hit;
    if (this.streets && this.zoomAt(this.cam.w) > FLATTEN[1]) return null;   // 走在街上時,點地面不該被帶去別座島
    // 視線由上往下穿過每座島的柱體,最先碰到的就是點到的島
    const { w: W, h: H } = this.size, v = new THREE.Vector3((px / W) * 2 - 1, 1 - (py / H) * 2, 0.5).unproject(this.camera);
    const o = this.camera.position, d = v.sub(o).normalize();
    if (d.y >= 0) return null;
    let best: Block | null = null, near = Infinity;
    for (const b of this.blocks) {
      const top = this.climb(b, Infinity) * this.u.uExag.value, t0 = (top - o.y) / d.y, t1 = -o.y / d.y;
      const steps = Math.max(1, Math.ceil(((t1 - t0) * Math.hypot(d.x, d.z)) / Math.max(3, Math.sqrt(b.area) * 0.06)));
      for (let i = 0; i <= steps; i++) {
        const t = t0 + ((t1 - t0) * i) / steps;
        if (t >= near) break;
        const x = o.x + d.x * t, y = -(o.z + d.z * t);
        if (x < b.box[0] || x > b.box[2] || y < b.box[1] || y > b.box[3] || !b.rings.some((r) => inRing(x, y, r))) continue;
        near = t; best = b; break;
      }
    }
    return best && best !== this.landed ? { area: best.key } : null;
  }
  point(hit: Hit | null) {
    if (hitKey(this.hover) === hitKey(hit)) return false;
    this.hover = hit;
    return true;
  }

  // ── 標籤 ──

  private label(input: SceneInput) {
    const g = this.overlay, { w: W, h: H } = this.size, dpr = this.renderer.getPixelRatio(), { budget, ping } = input;
    if (g.canvas.width !== Math.round(W * dpr) || g.canvas.height !== Math.round(H * dpr)) { g.canvas.width = Math.round(W * dpr); g.canvas.height = Math.round(H * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.textAlign = "center"; g.textBaseline = "middle"; g.lineJoin = "round";
    this.tags = []; this.doors = [];
    const exag = this.u.uExag.value, unit = this.u.uUnit.value, taken: Rect[] = [...this.covered];
    const plates: (() => void)[] = [];
    /** 立牌:白底字牌+一根細桿插在 (footX, foot)。aside=原位擠不下時可以往旁邊挪,用斜桿連回島上 */
    const sign = (text: string, footX: number, foot: number, o: { size: number; bg?: string; fg: string; hit?: Hit; pole?: number; halo?: string; aside?: boolean }) => {
      g.font = `700 ${o.size}px ${FONT}`;
      const w = g.measureText(text).width + (o.bg ? 14 : 6), h = o.size * 1.64;
      const free = ([x, y]: XY): boolean => x - w / 2 >= 4 && x + w / 2 <= W - 4 && y - h / 2 >= 4 && y + h / 2 <= H - 4 && !taken.some((t) => clash([x - w / 2, y - h / 2, w, h], t));
      const home: XY = [footX, foot - (o.pole ?? 0) - h / 2], out = w / 2 + 16;
      const spot = [home, ...(o.aside ? ASIDE.map(([dx, dy]): XY => [footX + dx * out, home[1] + dy * h]) : [])].find(free);
      if (!spot) return false;
      const [x, y] = spot, rect: Rect = [x - w / 2, y - h / 2, w, h], moved = spot !== home;
      taken.push(rect);
      if (o.hit) this.tags.push({ rect, hit: o.hit });
      if (o.bg && o.pole) {
        g.strokeStyle = o.bg; g.lineWidth = 2; g.beginPath();
        g.moveTo(moved ? Math.max(rect[0] + 4, Math.min(rect[0] + w - 4, footX)) : x, y < foot ? y + h / 2 : y - h / 2); g.lineTo(footX, foot); g.stroke();
      }
      const plate = () => {
        g.font = `700 ${o.size}px ${FONT}`;
        if (o.bg) { g.fillStyle = o.bg; g.beginPath(); g.roundRect(...rect, 3); g.fill(); }
        if (o.halo) { g.strokeStyle = o.halo; g.lineWidth = 4; g.strokeText(text, x, y + 1); }
        g.fillStyle = o.fg; g.fillText(text, x, y + 1);
      };
      // 挪到旁邊的牌子桿子比較長:等桿子都畫完再畫字牌,才不會劃過別人的字
      if (o.aside) plates.push(plate); else plate();
      return true;
    };

    const street = this.u.uStreet.value > 0.5, zoom = zoomOf(unit), near = street || this.landed != null || unit < 1;
    const facades = !near ? [] : street
      ? this.town.filter((h) => Math.abs(h.at[0] - this.cam.x) < this.cam.w * 1.4 && Math.abs(h.at[1] - this.cam.y) < this.cam.w * 1.4)
      : this.homes.filter((h) => !this.landed || h.block!.key === this.landed.key);
    // 房子的大小跟 raiseHomes 的 shader 同一套算法,牌子才插得準
    const wide = street ? Math.max(LOT, unit * LOT_PX) * this.u.uStreet.value : unit * this.u.uHouse.value * (1 - this.u.uStreet.value);
    const spots = facades.map((h) => {
      const base = this.climb(h.block, h.tier) * exag + 1.6 * this.u.uLift.value;
      const foot = this.at(h.at[0], h.at[1], base), roof = this.at(h.at[0], h.at[1], base + wide * (HOUSE.h + HOUSE.roof * 0.6));
      return { h, foot, roof, w: Math.max(12, (wide * 1.2) / unit) };
    }).filter((s) => s.foot.x > -40 && s.foot.x < W + 40 && s.foot.y > -40 && s.roof.y < H + 40);
    for (const s of spots) this.doors.push({ rect: [s.foot.x - s.w / 2, s.roof.y, s.w, s.foot.y - s.roof.y], hit: { project: s.h.project }, depth: s.foot.depth });

    // 車站與交流道的記號畫在最底下,名字等建案的牌子都放好再找空位
    const stops = !street ? [] : this.stops.filter((st) => Math.abs(st.at[0] - this.cam.x) < this.cam.w * 1.4 && Math.abs(st.at[1] - this.cam.y) < this.cam.w * 1.4)
      .map((st) => ({ st, p: this.at(st.at[0], st.at[1], 0) })).filter(({ p }) => p.x > 0 && p.x < W && p.y > 0 && p.y < H);
    for (const { st, p } of stops) {
      g.lineWidth = 3; g.strokeStyle = st.color; g.fillStyle = st.open ? st.color : "#fff";
      g.beginPath();
      if (st.road) { g.moveTo(p.x, p.y - 8); g.lineTo(p.x + 8, p.y); g.lineTo(p.x, p.y + 8); g.lineTo(p.x - 8, p.y); g.closePath(); } else g.arc(p.x, p.y, 6, 0, Math.PI * 2);
      g.fill(); g.stroke();
    }

    const hover = this.hover, marked = input.marked ? refKey(input.marked) : null, over = hover && "project" in hover ? refKey(hover.project) : null;
    if (near) {
      const rank = (h: Home) => (h.key === marked ? 1e6 : 0) + (h.key === over ? 1e5 : 0) + (h.tone === "alert" ? 3e4 : 0) + (h.fresh ? 1e4 : 0) + (canAfford(h.price, budget, ping) ? 5e3 : 0) + Math.min(h.deals, 4e3);
      for (const s of [...spots].sort((a, b) => rank(b.h) - rank(a.h))) {
        const { h } = s, on = h.key === marked, [bg, fg] = on ? [ROOF, "#fff"] : h.key === over ? [SUN, INK] : h.tone === "plain" && !canAfford(h.price, budget, ping) ? OVER : TONE[h.tone];
        sign(`${h.project.name} ${h.text}`.trim(), s.roof.x, s.roof.y, { size: on ? 16 : 13, hit: { project: h.project }, bg, fg, pole: 7 });
      }
    }
    for (const { st, p } of stops) sign(st.open ? st.name : `${st.name}（施工中）`, p.x, p.y + 32, { size: 13, fg: st.color, halo: "rgba(255,255,255,.92)" });
    if (this.landed || street) {
      const b = this.landed;
      if (b && !street) for (const st of b.stations) {
        const p = this.at(st.at[0], st.at[1], this.climb(b, this.tierAt(this.blocks.indexOf(b), st.at)) * exag + 3);
        sign(st.open ? st.name : `${st.name}（施工中）`, p.x, p.y + 32, { size: 13, fg: INK, halo: "rgba(255,255,255,.9)" });
      }
      if (zoom < FLATTEN[1]) for (const o of this.blocks) if (o.key !== b?.key && o.price != null) {
        const p = this.at(o.cx, o.cy, street ? this.climb(o, Infinity) * exag : 2);
        sign(`${o.label} ${Math.round(o.price)}`, p.x, p.y + 10, { size: 13, fg: "#fff", hit: { area: o.key }, halo: "rgba(8,60,92,.8)" });
      }
      return;
    }
    const rank = (b: Block) => (hover && "area" in hover && hover.area === b.key ? 1e6 : 0) + (b.price != null ? 1e4 : 0) + (canAfford(b.price, budget, ping) ? 1e3 : 0) + b.projects.length;
    // 買得起的插白牌子;超出預算的只在島上寫字,退到後面去。
    // 全台圖只有二十來個縣市,每個都要看得到:小島先選位置,擠不下就挪到旁邊
    const whole = this.geo.scale > 1, order = whole ? (m: Block, n: Block) => rank(n) - rank(m) > 9e5 ? 1 : rank(m) - rank(n) > 9e5 ? -1 : m.area - n.area : (m: Block, n: Block) => rank(n) - rank(m);
    let left = whole ? Infinity : Math.round(W / 45);
    for (const b of [...this.blocks].sort(order)) {
      if (!left) break;
      const lit = hover && "area" in hover && hover.area === b.key;
      if (b.price == null && !lit) continue;
      const ok = canAfford(b.price, budget, ping), p = this.at(b.cx, b.cy, b.z * exag), hit = { area: b.key };
      const value = b.price == null ? "成交太少" : `${input.height === "price" ? Math.round(b.price) : Math.floor(pingFor(budget, b.price))}`;
      const placed = lit ? sign(`${b.label} ${value}`, p.x, p.y, { size: 16, bg: SUN, fg: INK, hit, pole: 12 })
        : ok ? sign(`${b.label} ${value}`, p.x, p.y, { size: 13, bg: "#fff", fg: INK, hit, pole: 9, aside: whole })
        : sign(`${b.label} ${value}`, p.x, p.y, whole ? { size: 13, bg: "#f6ecce", fg: "#5d5236", hit, pole: 9, aside: true } : { size: 12, fg: "#5d5236", hit, halo: "rgba(248,240,216,.85)" });
      if (placed) left--;
    }
    for (const plate of plates) plate();
  }

  dispose() {
    this.scene.traverse((o) => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); o.customDepthMaterial?.dispose(); } });
    this.streets?.dispose(); this.data.dispose(); this.bed.map?.dispose(); this.sun.shadow.map?.dispose();
    this.renderer.dispose();
  }
}
