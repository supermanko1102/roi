import * as THREE from "three";
import { cityByName } from "@/lib/cities";
import { inRing } from "@/lib/geo";
import { signedArea, toLngLat, toXY, unitAt, zoomOf, type IslandGeo, type XY } from "@/lib/island-geo";
import { Flight } from "@/lib/island-flight";
import {
  RISE, onLand, refKey, targetHeight, type Block, type Camera, type Hit, type ProjectRef, type SceneInput, type Stop, type TownHouse, type View,
} from "@/lib/island-blocks";
import { TIER, terrace, type Terrain } from "@/lib/island-terrain";
import { AREA_SIGN_ZOOM, MAX_ZOOM, OVERHEAD, STREET_SLACK, STREET_ZOOM } from "@/lib/map-const";
import { StreetGround, type Shot, type StreetStatus } from "@/lib/street-ground";
import { LAND } from "@/lib/street-style";

// 島圖的 3D 世界(three.js,不碰 React)。全部由資料生成,沒有外部模型檔。
// 座標:1 單位=10 公尺,x 向東、z 向南、y 向上。
// 遠看是一座座島;走近到 STREET_ZOOM 就退潮:島與島之間的水退掉、島沉平,整片接成鋪著街道(street-ground)的陸地,建案站到真正的位置。
// 地形=價格:每座島是一層層往上的梯田(island-terrain),一階=一坪貴 20 萬;顏色跟真的山一樣,由低到高是草地、沙地、岩石、雪。
// 房子只表示「這裡有一個建案」,每棟長得一模一樣。
// 每座島的高度與單價放在一張小貼圖(uData),shader 依島的編號查表;登島、換圖時的升降變色不必重建幾何。
// 一張圖(Stage)先在旁邊分好幾格蓋完再整張換上,換圖時鏡頭不會頓住;材質從頭到尾共用同一套,不重新編譯。

const SEA = 0x0b4f78, INK = "#10222e", ROOF = "#d8402f", SUN = "#ffcf33";
const FONT = "'PingFang TC','Noto Sans TC','Microsoft JhengHei',sans-serif";
const FOV = 26;
const REF_SCALE = 0.168;
const SHALLOWS = 900;           // 海床貼圖比陸地多畫這麼寬的淺灘
/** 走到街道上、或沒有「整片海」可以退回去時,離島後看多寬 */
const OFFING = 2300;

type RGB = [number, number, number];
type Tint = [at: number, ...rgb: RGB];
// 顏色就是海拔,全台同一把尺:便宜是濃綠的草地,往上依序是淺草、沙地、赭土、岩石,最貴的是雪山
const COVER: Tint[] = [[12, 56, 126, 60], [30, 82, 152, 66], [42, 118, 176, 76], [54, 160, 194, 92], [66, 214, 196, 128], [90, 208, 166, 110], [120, 186, 142, 110], [145, 176, 156, 146], [165, 222, 222, 224], [200, 250, 252, 254]];
/** 草長到一坪幾萬為止:從這裡開始變少 → 完全沒有 */
const GRASS: [number, number] = [54, 66];
const SAND: RGB = [214, 200, 158];
/** 看街道時每座島都降成一片這麼高的平地:高低在島圖上講完了,街上不要被山擋住 */
const FLAT = 5;

const linear = (c: number) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const hex = (c: string): RGB => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as RGB;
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
/** 草有多茂盛 */
const GRASSY = /* glsl */`float grassy(float e){ return (1.0 - smoothstep(${GRASS[0].toFixed(1)}, ${GRASS[1].toFixed(1)}, e)) * step(0.5, e); }`;
/** uData:每座島一格 (高度, 退到後面多少, 一坪單價·0=沒有行情, 是否被指著) */
const TABLE = /* glsl */`
uniform highp sampler2D uData; uniform float uExag; uniform float uUnit; uniform float uStreet; uniform float uHouse; uniform float uClose;
vec4 isle(float id){ return texelFetch(uData, ivec2(int(id + 0.5), 0), 0); }
/** 第 tier 階的高度;看街道時各階一起降成平地,路才不會斷 */
float climb(vec4 st, float tier){ return tier < 0.5 ? 0.0 : mix(min(tier * ${(TIER * RISE).toFixed(3)}, st.x), min(st.x, ${FLAT.toFixed(1)}), uStreet); }
/** 第 tier 階相當於一坪幾萬 */
float worth(vec4 st, float tier){ return min(tier * ${TIER.toFixed(1)}, st.z); }
${GRASSY}
`;
/** 退到後面的島:蒙上一層海霧,還在原地但不搶眼 */
const HAZE = /* glsl */`
vec3 haze(vec3 c, float m){ return mix(c, mix(vec3(dot(c, vec3(0.3, 0.59, 0.11))), vec3(0.03, 0.15, 0.24), 0.5), m * 0.72); }
`;
/** street:地面上某一點的街道顏色,a=要蓋多少(貼圖範圍外、街道還沒載好都是 0)。
 *  paved:鋪好街道的陸地。島上和退了潮的地方用同一個顏色,接起來才看不出縫;街道還沒來就是一片草地 */
const STREETS = /* glsl */`
uniform sampler2D uMap; uniform mat3 uMapAt; uniform float uMapOn; uniform float uStreet;
const vec3 STREET_TINT = vec3(0.60, 0.59, 0.56);
vec3 paved(vec4 road){ return mix(${vec3(hex(LAND))}, road.rgb, road.a) * STREET_TINT; }
vec4 street(vec2 ground){ vec2 q = (uMapAt * vec3(ground.x, -ground.y, 1.0)).xy;
  vec2 e = smoothstep(vec2(0.0), vec2(0.1), q) * smoothstep(vec2(0.0), vec2(0.1), 1.0 - q);   // 邊緣淡出;貼圖比畫面大一圈,停下來時看不到
  return vec4(texture2D(uMap, q).rgb, e.x * e.y * uMapOn); }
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
      .replace("#include <common>", `#include <common>\nuniform float uUnit; uniform float uTime;\n${NOISE}${HAZE}${STREETS}${fragment.head}`)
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
/** 一塊牌子。記得上一格的樣子,淡入淡出、位置才不會一格一格跳 */
type Sign = { text: string; size: number; bg?: string; fg: string; halo?: string; hit?: Hit; footX: number; foot: number; pole: number; aside: boolean; rect: Rect; slot: number; slide: XY; alpha: number; seen: number };
type Bed = { canvas: HTMLCanvasElement; map: THREE.CanvasTexture; x0: number; y0: number; x1: number; y1: number };
/** 蓋好的一張圖。換圖時先在旁邊蓋好,再整張換上 */
type Stage = {
  geo: IslandGeo; blocks: Block[]; group: THREE.Group; bed: Bed; lands: Land[][];
  table: Float32Array; data: THREE.DataTexture;
  shade: number[]; mist: number[];       // 每座島目前顯示的單價、退到後面多少(動畫中會變)
  small: boolean;                        // 這一層的島普遍很小(生活圈)
  range: IslandGeo["box"];               // 鏡頭能走到哪裡
  houses: TownHouse[] | null; homes: Home[]; homeMeshes: THREE.Mesh[]; where: Map<string, number>;
  grove: THREE.Mesh | null; planted: boolean; sown?: Generator<void, unknown>;   // 種到一半就被換下來的,回來時接著種
};
/** 別的縣市平常就退後一點;登上一座島時,其他島退得更後面 */
const FAR_MIST = 0.32, ASIDE_MIST = 0.8;
/** 走在街上時,離岸多近還算在那座島上(1 單位=10 公尺) */
const SHORE_REACH = 130;
/** 手放開後地圖滑行多久(ms) */
const DRIFT_MS = 320;
/** 退潮、漲潮要多久(ms) */
const TIDE_MS = 720;
/** 往外退時,離看街道的界線還有這麼多級就開始漲潮 */
const EARLY_FLOOD = 0.8;
/** 換圖時舊畫面多久淡完(ms) */
const GHOST_MS = 260;
/** 牌子原位擠不下時依序試的位置:[左右幾個牌寬, 上下幾個牌高] */
const ASIDE: XY[] = [[0, -1.1], [-1, 0], [1, 0], [0, 1.6], [-1, -1.1], [1, -1.1], [0, -2.2], [-1, 1.2], [1, 1.2], [0, 2.7], [-1.5, 0], [1.5, 0], [0, -3.3]];
const clash = (a: Rect, b: Rect) => a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];
const within = (x: number, y: number, [rx, ry, w, h]: Rect, pad = 0) => x >= rx - pad && x <= rx + w + pad && y >= ry - pad && y <= ry + h + pad;
const hitKey = (h: Hit | null) => (h == null ? "" : "area" in h ? `島${h.area}` : refKey(h.project));
const smooth = (a: number, b: number, v: number) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/** 一個建案在場景裡的樣子。島上站在示意位置(plot,散開不重疊),放大時一路走到真正的位置(at) */
type Home = {
  project: ProjectRef; key: string; block: Block | null; id: number; price: number | null; deals: number; fresh: boolean;
  at: XY; tier: number;                  // 真正的位置,站在第幾階
  plot: XY | null; step: number;         // 島上的示意位置,站在第幾階;null=島上不畫,街道上才出現
  town: boolean;                         // 街道上要不要出現(被篩掉的不出現)
  tag: string;                           // 島上牌子的數字
  text: string; tone: TownHouse["tone"]; // 街道上的牌子
};
/** 每棟房子都是同一個模型(寬、高、深、樓層高,以寬度為 1) */
const HOUSE = { w: 1, h: 0.96, d: 0.82, storey: 0.32, roof: 0.5, turn: 0.42 };
/** 島上的房子在畫面上多寬(px):不管哪座島都一樣大,只跟遠近有關 */
const housePx = (unit: number) => 20 - 15.4 * smooth(0.9, 4, unit) - 2 * smooth(6, 14, unit);
/** 街道上一個建案的占地(30 公尺見方);遠一點時放大到至少看得見、點得到 */
const LOT = 3, LOT_PX = 15;
const TONE: Record<TownHouse["tone"], [bg: string, fg: string]> = {
  plain: ["#fff", INK], soft: ["#eef3f6", "#51626e"], alert: ["#a23e2d", "#fff"],
};

export class IslandWorld {
  hover: Hit | null = null;
  azimuth = 0;
  private turnTo = 0;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FOV, 1, 10, 60000);
  private sun = new THREE.DirectionalLight(0xfff0d6, 3.1);
  private sea: THREE.Mesh;
  private u = {
    uData: { value: null as THREE.Texture | null }, uExag: { value: 6 }, uUnit: { value: 6 }, uTime: { value: 0 },
    uHouse: { value: 20 }, uClose: { value: 0 }, uGrove: { value: 0 }, uTrees: { value: 0 }, uMarked: { value: -1 }, uLit: { value: -1 }, uBed: { value: null as THREE.Texture | null }, uBedAt: { value: new THREE.Vector4(0, 0, 1, 1) },
    uStreet: { value: 0 },       // 退潮的程度:0=島和海 1=整片陸地、鋪著街道
    uMap: { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) as THREE.Texture }, uMapAt: { value: new THREE.Matrix3() }, uMapOn: { value: 0 },
  };
  /** 材質只做一次,每張圖共用:換圖時丟掉重做的話,著色器要重新編譯,畫面會凍住 */
  private kit = new Map<string, { main: THREE.Material; depth?: THREE.Material }>();

  // ── 現在這張圖、正在蓋的下一張 ──
  private stage: Stage | null = null;
  private job: Generator<void, Stage> | null = null;
  private asked: Block[] | null = null;            // 版面最後要求的是哪一張
  private waiting: Stage | null = null;            // 蓋好了,等鏡頭退得夠遠再換上
  private spare: { blocks: Block[]; job: Generator<void, Stage> } | null = null;   // 使用者多半要去的那張,有空先蓋
  private garden: { stage: Stage; job: Generator<void, unknown> } | null = null;   // 換上之後才種樹,島先出來
  private ghost: { image: HTMLCanvasElement; x: number; y: number; at: XY; unit: number; alpha: number } | null = null;   // 上一張圖最後的畫面,淡出用
  private built = new Map<Block[], Stage>();       // 蓋過的留幾張,來回走不用重蓋
  private wanted: string | null = null;            // 版面要求登上的島;圖還沒蓋好就先記著
  private houses: TownHouse[] = [];
  private housesDue = false;
  private stops: Stop[] = [];
  private streets: StreetGround | null = null;

  // ── 鏡頭 ──
  private cam: Camera = { x: 0, y: 0, w: 0 };      // w=0:還沒決定從哪裡開場
  private goal: Camera = { x: 0, y: 0, w: 0 };
  private flight: Flight | null = null;
  private soar = false;          // goal 剛換到遠方:下一格起飛
  private drift: { x: number; y: number } | null = null;   // 手放開後的滑行速度(px/ms)
  private offshore: Camera | "home" | null = null;
  private home = true;           // 鏡頭還停在「整片海入鏡」,使用者沒動過
  private outward = false;       // 正從一帶退回全台:先退到看得見所有縣市,圖好了再換
  private framing: string | null = null;           // 正飛往哪個縣市;換了圖要重新對準
  private landed: Block | null = null;
  private ashore = 0;            // 登島的程度,0=在海上 1=完全登上
  private rise = 0;              // 地形要拉高幾倍
  private inland = false;        // 在看街道:島與島之間的水退掉了
  private tide = -1;             // 退潮走到哪裡,0=漲滿 1=退光;-1=剛開場,直接到位
  private refit = false;
  private fitted = false;        // 鏡頭還停在「整座島剛好入鏡」,使用者沒動過
  private start: { lng: number; lat: number; zoom: number } | null = null;

  /** 被按鈕蓋住的地方,牌子不要放在底下 */
  covered: [x: number, y: number, w: number, h: number][] = [];
  private signs = new Map<string, Sign>();
  private widths = new Map<string, number>();
  private frameNo = 0;
  private labelAt = 0;
  /** 牌子還在淡入淡出 */
  fading = false;
  private doors: { rect: Rect; hit: Hit; depth: number }[] = [];
  private size = { w: 0, h: 0 };
  private pitch = 0.9;

  /** onStreets:街道要疊在島上時才傳;畫面需要重畫就會被呼叫。不傳=只看島,不載街道 */
  constructor(canvas: HTMLCanvasElement, private overlay: CanvasRenderingContext2D, private firstGeo: IslandGeo, private light: boolean, onStreets?: () => void) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.scene.background = new THREE.Color(SEA);
    if (onStreets) { this.streets = new StreetGround(this.renderer, light ? 2.4e6 : 6e6, onStreets); Object.assign(this.u, this.streets.uniforms); }
    this.scene.add(new THREE.HemisphereLight(0xdcf1ff, 0x5f9bb0, 2.25), this.sun, this.sun.target);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.setScalar(light ? 1024 : 2048);
    this.sun.shadow.bias = -0.0004;
    this.sea = this.ocean();
    this.scene.add(this.sea);
  }

  get ready() { return this.stage != null; }
  private get blocks() { return this.stage?.blocks ?? []; }
  private get geo() { return this.stage?.geo ?? this.firstGeo; }

  // ── 換圖:先在旁邊蓋好,再整張換上 ──

  /** 版面要看哪一張圖、登上哪座島。圖還沒蓋好之前,原本那張照常可以飛、可以點 */
  show(geo: IslandGeo, blocks: Block[], selected: string | null) {
    this.wanted = selected;
    if (blocks !== this.asked && blocks.length) {
      this.asked = blocks;
      const kept = this.built.get(blocks), ahead = this.spare?.blocks === blocks ? this.spare.job : null;
      this.job?.return(undefined as never); this.job = null; this.waiting = null;
      if (kept) this.arrive(kept); else this.job = ahead ?? this.build(geo, blocks);
      if (ahead) this.spare = null;
    }
    if (!this.job && !this.waiting) this.visit(selected);
  }
  /** 蓋好的圖換上去。退回全台時,近看一整個縣市就是一片草地,所以先退到看得見整帶再換;那之前旁邊的縣市本來就看得到 */
  private arrive(s: Stage) {
    if (this.stage && s !== this.stage && this.outward && (this.soar || this.flight) && this.cam.w < this.seaView().w * 0.8) { this.waiting = s; this.built.set(s.blocks, s); }
    else { this.waiting = null; this.install(s); }
  }
  /** 使用者可能要去這張圖:有空就先蓋著 */
  prepare(geo: IslandGeo, blocks: Block[]) {
    if (blocks !== this.asked && blocks !== this.spare?.blocks && !this.built.has(blocks)) {
      this.spare?.job.return(undefined as never);
      this.spare = { blocks, job: this.build(geo, blocks) };
    }
  }

  /** 每一格花 ms 蓋下一張圖,蓋好就換上;沒有要換的就種樹、先蓋可能要去的。回傳畫面要不要重畫 */
  work(ms: number): boolean {
    const until = performance.now() + ms;
    const run = <T>(job: Generator<void, T>) => { for (;;) { const step = job.next(); if (step.done || performance.now() >= until) return step; } };
    if (this.waiting) { this.arrive(this.waiting); return true; }
    if (this.job) {
      const step = run(this.job);
      if (step.done) { this.job = null; this.arrive(step.value); }
      return true;
    }
    if (this.garden) {
      const { stage, job } = this.garden;
      if (run(job).done) { stage.planted = true; this.garden = null; }
      return true;
    }
    if (this.spare) {
      const { blocks, job } = this.spare, step = run(job);
      if (step.done) { this.built.set(blocks, step.value); this.spare = null; this.prune(); }
    }
    return false;
  }
  /** 只留最近幾張 */
  private prune() {
    for (const [key, x] of this.built) { if (this.built.size <= 4) return; if (x !== this.stage) { this.built.delete(key); this.scrap(x); } }
  }

  private blank(geo: IslandGeo, blocks: Block[]): Stage {
    const n = blocks.length, table = new Float32Array((n + 1) * 4);   // 最後一格是「海平面」:不在任何一座島上的建案站在這裡
    const near = blocks.filter((b) => !b.far), all = [geo.box, ...blocks.map((b) => b.box)], canvas = document.createElement("canvas"), most = this.light ? 1024 : 2048;
    const x0 = geo.box[0] - SHALLOWS, y0 = geo.box[1] - SHALLOWS, x1 = geo.box[2] + SHALLOWS, y1 = geo.box[3] + SHALLOWS, fit = most / Math.max(x1 - x0, y1 - y0);
    canvas.width = Math.round((x1 - x0) * fit); canvas.height = Math.round((y1 - y0) * fit);
    const map = new THREE.CanvasTexture(canvas); map.anisotropy = 4;
    return {
      geo, blocks, group: new THREE.Group(), lands: [], table, data: new THREE.DataTexture(table, n + 1, 1, THREE.RGBAFormat, THREE.FloatType),
      bed: { canvas, map, x0, y0, x1, y1 },
      shade: blocks.map((b) => b.price ?? 0), mist: blocks.map((b) => (b.far ? FAR_MIST : 0)),
      small: near.map((b) => b.area).sort((a, b) => a - b)[near.length >> 1] < 60_000,
      range: [Math.min(...all.map((b) => b[0])), Math.min(...all.map((b) => b[1])), Math.max(...all.map((b) => b[2])), Math.max(...all.map((b) => b[3]))],
      houses: null, homes: [], homeMeshes: [], where: new Map(), grove: null, planted: false,
    };
  }

  private *build(geo: IslandGeo, blocks: Block[]): Generator<void, Stage> {
    const s = this.blank(geo, blocks), mesh = new Mesh3(), foam = { pos: [] as number[], dir: [] as number[], index: [] as number[] };
    let done = false;
    try {
      yield* this.paintBed(s); yield;
      this.renderer.initTexture(s.bed.map); yield;
      for (const [i, b] of blocks.entries()) { s.lands.push(raise(mesh, foam, b, i)); yield; }
      this.buildLand(s, mesh, foam); yield;
      this.buildRails(s); yield;
      this.buildHomes(s, []); done = true;
      return s;
    } finally { if (!done) this.scrap(s); }   // 蓋到一半不要了
  }
  private *forest(s: Stage): Generator<void> {
    yield* this.plant(s, s.blocks.filter((b) => !b.far), this.light ? 2600 : 6500, 5, 0x51ed, 0.036, false);
    yield* this.plant(s, s.blocks.filter((b) => b.far), this.light ? 500 : 1300, 3, 0x51ed, 0.036, false);
  }
  /** 留住舊圖最後的畫面。淡出時跟著鏡頭一起移動縮放,看起來是一塊地裂成好幾座島,不是換了一張圖 */
  private keepGhost(k: number, dx: number, dy: number) {
    const from = this.renderer.domElement, { w, h } = this.size;
    if (!w || !h || !this.frameNo) return;
    this.renderer.render(this.scene, this.camera);     // 畫布的內容不會留到下一格,要在同一格裡畫完馬上抄走
    const image = this.ghost?.image ?? document.createElement("canvas");
    image.width = Math.round(w); image.height = Math.round(h);
    const g = image.getContext("2d")!;
    g.drawImage(from, 0, 0, image.width, image.height);
    if (this.goal.w > this.cam.w) {       // 正在拉遠:舊畫面會縮小,四邊先淡掉才看不到方框
      g.globalCompositeOperation = "destination-in";
      for (const [x, y] of [[image.width, 0], [0, image.height]]) {
        const fade = g.createLinearGradient(0, 0, x, y);
        fade.addColorStop(0, "transparent"); fade.addColorStop(0.18, "#000"); fade.addColorStop(0.82, "#000"); fade.addColorStop(1, "transparent");
        g.fillStyle = fade; g.fillRect(0, 0, image.width, image.height);
      }
    }
    const p = this.at(this.cam.x, this.cam.y, 0);
    this.ghost = { image, x: p.x, y: p.y, at: [this.cam.x * k + dx, this.cam.y * k + dy], unit: (this.cam.w / this.reach) * k, alpha: 1 };
  }

  private install(s: Stage) {
    const old = this.stage;
    if (old === s) return;
    if (old) {
      const k = old.geo.scale / s.geo.scale, other = old.geo !== s.geo, slot = new Map(old.blocks.map((b, i) => [b.key, i]));
      // 金門在全台圖上畫得比實際近:飛到一半換圖時,連人帶鏡頭一起移到真正的位置
      let dx = 0, dy = 0;
      if (other && this.framing) {
        const middle = (of: Block[]) => { const b = of.filter((x) => x.city === this.framing).map((x) => x.box); return b.length ? [(Math.min(...b.map((x) => x[0])) + Math.max(...b.map((x) => x[2]))) / 2, (Math.min(...b.map((x) => x[1])) + Math.max(...b.map((x) => x[3]))) / 2] : null; };
        const a = middle(old.blocks), b = middle(s.blocks);
        if (a && b && Math.hypot(b[0] - a[0] * k, b[1] - a[1] * k) > 3000) { dx = b[0] - a[0] * k; dy = b[1] - a[1] * k; }
      }
      if (!dx && !dy) this.keepGhost(k, dx, dy);
      for (const c of [this.cam, this.goal]) { c.x = c.x * k + dx; c.y = c.y * k + dy; c.w *= k; }
      this.flight = this.flight?.moved(k, dx, dy) ?? null;
      if (this.anchor) {      // 放大到一半換圖:繼續釘著同一個地點
        const { px, py, at } = this.anchor, e = this.u.uExag.value, [x, y, h] = at(e), z = h / e;
        this.anchor = { px, py, at: (exag) => [x * k + dx, y * k + dy, z * exag] };
      }
      if (other) { this.offshore = null; this.landed = null; }
      // 新的島從它原本所在的那塊地長出來:縣市 → 行政區 → 生活圈,高度和顏色都接著原來的走
      s.blocks.forEach((b, i) => {
        const j = slot.get(b.key) ?? slot.get(`${b.city}|${b.district}`) ?? slot.get(b.city);
        b.z = j == null ? targetHeight(b) : old.blocks[j].z;
        s.shade[i] = j == null || b.price == null ? b.price ?? 0 : old.shade[j] || b.price;
        s.mist[i] = j == null ? (b.far ? FAR_MIST : 0) : old.mist[j];
      });
      this.scene.remove(old.group);
    } else for (const b of s.blocks) b.z = 0;   // 開場:島從海裡升起來
    this.stage = s;
    this.scene.add(s.group);
    this.built.delete(s.blocks); this.built.set(s.blocks, s); this.prune();
    if (this.garden && this.garden.stage !== s) { this.garden.stage.sown = this.garden.job; this.garden = null; }
    if (!s.planted) this.garden = { stage: s, job: s.sown ?? this.forest(s) };
    this.u.uTrees.value = s.planted ? 1 : 0;
    const { x0, y0, x1, y1, map } = s.bed;
    this.u.uData.value = s.data; this.u.uBed.value = map; this.u.uBedAt.value.set(x0, y0, x1 - x0, y1 - y0);
    this.sea.position.set((x0 + x1) / 2, 0, -(y0 + y1) / 2);   // 海面跟著這一帶走,南部才不會看到海的邊緣
    this.hover = null;
    const landed = this.landed?.key;
    this.landed = s.blocks.find((b) => b.key === landed) ?? null;
    if (this.landed) this.thicken(this.landed); else { this.fitted = false; this.refit = false; }
    if (s.houses !== this.houses && (this.houses.length || s.houses?.length)) this.housesDue = true;
    this.pose = "";                             // 換了圖就算動過:停下來時要重新回報
    if (s.geo.scale > 1) this.outward = false;
    if (this.framing) this.frame(this.framing);
    this.visit(this.wanted);
  }

  private scrap(s: Stage) {
    s.group.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    s.data.dispose(); s.bed.map.dispose();
  }

  /** 趁畫面靜下來先把所有材質編譯好:沒看過的東西第一次出現時才編譯,會剛好卡在飛行途中 */
  private warmed = false;
  warm() {
    if (this.warmed || !this.stage) return;
    this.warmed = true;
    const ring: XY[] = [[0, 0], [90, 0], [90, 90], [0, 90]], real = this.stage;
    const block: Block = {
      key: "", name: "", label: "", city: "", district: "", rings: [ring], box: [0, 0, 90, 90], cx: 45, cy: 45, area: 8100, price: 30, deals: 9, gap: 20, z: 1,
      projects: [{ name: "", city: "", district: "", price: 30, deals: 9, at: [45, 45] }], plots: [[45, 45]], rails: [[[10, 10], [80, 80]]], stations: [{ name: "", open: true, at: [20, 20] }],
    };
    const s = this.blank({ ...real.geo, box: [0, 0, 90, 90] }, [block]), mesh = new Mesh3(), foam = { pos: [] as number[], dir: [] as number[], index: [] as number[] };
    s.lands = [raise(mesh, foam, block, 0)];
    this.buildLand(s, mesh, foam); this.buildRails(s); this.buildHomes(s, []);
    for (const grove of [false, true]) { const job = this.plant(s, [block], 4, 4, 1, 0.04, grove); while (!job.next().done); }
    void this.renderer.compileAsync(s.group, this.camera, this.scene).catch(() => { /* 編不了就等真的要畫時再編 */ }).then(() => {
      if (!this.renderer.domElement.isConnected || !this.stage) { this.scrap(s); return; }
      // 陰影用的材質要真的畫一次才會編譯;畫完馬上重畫原本的場景,瀏覽器只會顯示後面這張
      this.scene.add(s.group); this.renderer.shadowMap.needsUpdate = true; this.renderer.render(this.scene, this.camera);
      this.scene.remove(s.group); this.scrap(s);
      this.renderer.shadowMap.needsUpdate = true; this.renderer.render(this.scene, this.camera);
    });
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
          // 退潮:島與島之間的水只是為了把每一區分開,走近了就從岸邊往外退掉,露出真正的陸地。陸地以外才是真的水,照街道圖畫
          float solid = smoothstep(0.2, 0.45, bed.b), ebb = uStreet * 1.25 - (1.0 - bed.r) * 0.95 + (fbm(vW.xz / (uUnit * 46.0)) - 0.5) * 0.3 * uStreet;
          float dry = solid * smoothstep(0.0, 0.2, ebb), real = road.a * max((1.0 - solid) * uStreet, smoothstep(0.6, 1.0, uStreet));
          vec2 sl = slope(wp, uTime) * (1.0 - max(dry, real * 0.8));
          vec3 deepC = vec3(0.004, 0.066, 0.145), midC = vec3(0.010, 0.165, 0.285), shoalC = vec3(0.045, 0.40, 0.48);
          float shoal = clamp(bed.r + (fbm(vW.xz/ (uUnit*40.0))-0.5)*0.12*step(0.02, bed.r), 0.0, 1.0);
          vec3 seaC = mix(deepC, midC, smoothstep(0.0, 0.35, shoal));
          seaC = mix(seaC, shoalC, smoothstep(0.45, 1.0, shoal));
          seaC += (vec3(0.10, 0.20, 0.22) * bed.g * 0.55 + vec3(0.5) * max(0.0, bed.b - 0.502) * 2.0 * 0.28) * smoothstep(0.7, 3.2, uUnit);
          seaC *= 0.93 + 0.16 * clamp(sl.x + sl.y + 0.5, 0.0, 1.0);
          seaC = mix(seaC, road.rgb * STREET_TINT, real);
          vec3 shoreC = mix(vec3(0.42, 0.36, 0.20), paved(road), smoothstep(0.2, 0.55, ebb));   // 剛露出來的是濕沙
          diffuseColor.rgb = mix(seaC, shoreC, dry);`,
        normal: `roughnessFactor = mix(roughnessFactor, 0.92, max(dry, real)); normal = normalize((viewMatrix * vec4(normalize(vec3(sl.x*0.34, 1.0, sl.y*0.34)), 0.0)).xyz);`,
        emissive: `float fres = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 3.0);
          totalEmissiveRadiance += vec3(0.22, 0.42, 0.55) * fres * 0.5 * (1.0 - max(dry, real));`,
      });
    const mesh = new THREE.Mesh(g, m);
    mesh.receiveShadow = true; mesh.frustumCulled = false;
    return mesh;
  }

  private *paintBed(s: Stage): Generator<void> {
    const { canvas: c, map, x0, x1, y1 } = s.bed, g = c.getContext("2d")!, k = c.width / (x1 - x0);
    const path = (rings: XY[][], close = true) => {
      g.beginPath();
      for (const r of rings) { r.forEach(([x, y], i) => { const px = (x - x0) * k, py = (y1 - y) * k; if (i) g.lineTo(px, py); else g.moveTo(px, py); }); if (close) g.closePath(); }
    };
    g.globalCompositeOperation = "source-over"; g.fillStyle = "#000"; g.fillRect(0, 0, c.width, c.height);
    g.lineJoin = g.lineCap = "round"; g.globalCompositeOperation = "lighter";
    // R:離岸越近越淺(層層疊出漸層);G:區界;B:真正的陸地(128),上面再加軌道
    path(s.geo.land);
    for (const w of [190, 130, 80, 40]) { g.strokeStyle = "rgb(16,0,0)"; g.lineWidth = w * k; g.stroke(); }
    g.fillStyle = "rgb(84,0,0)"; g.fill();
    g.strokeStyle = "rgb(0,150,0)"; g.lineWidth = Math.max(1.4, 9 * k); g.stroke();
    // 各區的界線分開簡化過,中間會有細縫,所以連邊一起塗
    g.globalCompositeOperation = "lighten"; g.fillStyle = g.strokeStyle = "rgb(0,0,128)"; g.lineWidth = Math.max(1.4, 24 * k); g.fill(); g.stroke();
    g.globalCompositeOperation = "lighter";
    yield;
    path(s.blocks.flatMap((b) => b.rings));
    for (const w of [120, 84, 54, 30, 14]) { g.strokeStyle = "rgb(24,0,0)"; g.lineWidth = w * k; g.stroke(); }
    g.fillStyle = "rgb(46,0,0)"; g.fill();
    yield;
    path(s.geo.rails, false);
    g.strokeStyle = "rgb(0,0,120)"; g.lineWidth = Math.max(1.2, 7 * k); g.stroke();
    map.needsUpdate = true;
  }

  private put(s: Stage, name: string, geometry: THREE.BufferGeometry, vertex: { head: string; body: string }, fragment: { head: string; color: string; normal?: string; emissive?: string },
    o: { roughness?: number; cast?: boolean; flat?: boolean; twoSided?: boolean } = {}) {
    let kit = this.kit.get(name);
    if (!kit) {
      kit = {
        main: patch(new THREE.MeshStandardMaterial({ roughness: o.roughness ?? 0.92, flatShading: o.flat ?? true, side: o.twoSided ? THREE.DoubleSide : THREE.FrontSide }), this.u, vertex, fragment),
        depth: o.cast === false ? undefined : patch(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), this.u, vertex),
      };
      this.kit.set(name, kit);
    }
    const mesh = new THREE.Mesh(geometry, kit.main);
    mesh.frustumCulled = false; mesh.receiveShadow = true;
    if (kit.depth) { mesh.castShadow = true; mesh.customDepthMaterial = kit.depth; }
    s.group.add(mesh);
    return mesh;
  }

  private buildLand(s: Stage, mesh: Mesh3, foam: { pos: number[]; dir: number[]; index: number[] }) {
    this.put(s, "land", mesh.geometry(), {
      head: `attribute vec4 aLand; attribute float aTier; varying vec4 vLand; varying vec3 vW; varying vec4 vStat;`,
      body: `vec4 st = isle(aLand.x);
        transformed.y = mix(climb(st, aTier - 1.0), climb(st, aTier), aLand.y) * uExag + aLand.z * (1.0 - uStreet);
        vLand = vec4(aTier, aLand.y, worth(st, aTier), aLand.w); vW = transformed; vStat = st;`,
    }, {
      head: `varying vec4 vLand; varying vec3 vW; varying vec4 vStat;
        ${GRASSY}
        vec3 cover(float e){ return e < 0.5 ? ${vec3(SAND)} : ${ramp(COVER, "e")}; }`,
      color: `float grain = fbm(vW.xz * 0.11 + vW.y * 0.05), fine = fbm(vec2(vW.x + vW.z, vW.y * 2.4) * 0.35);
        float e = vLand.z, green = grassy(e);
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
        col = haze(col, vStat.y) + vStat.w * vec3(0.10, 0.08, 0.02);
        diffuseColor.rgb = mix(col, paved(street(vW.xz)), uStreet);`,
      // 沉平之後連崖壁的稜角也抹掉,街道上才不會有一條條摺痕
      normal: `normal = normalize(mix(normal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz), uStreet));`,
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(foam.pos, 3));
    g.setAttribute("aFoam", new THREE.Float32BufferAttribute(foam.dir, 4));
    g.setIndex(foam.index);
    if (!this.kit.has("foam")) this.kit.set("foam", { main: new THREE.ShaderMaterial({
      uniforms: this.u, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: `${TABLE} attribute vec4 aFoam; varying vec3 vF; varying float vE;
        void main(){ float w = clamp(uUnit * 9.0, 5.0, 46.0); vec3 p = position + vec3(aFoam.x, 0.0, aFoam.y) * aFoam.z * w;
          vF = p; vE = aFoam.z; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
      fragmentShader: `uniform float uTime; uniform float uUnit; uniform float uStreet; varying vec3 vF; varying float vE; ${NOISE}
        void main(){ float n = fbm(vF.xz / (uUnit * 11.0) + uTime * 0.05), w = vE + (n - 0.5) * 0.34;
          float edge = smoothstep(0.30, 0.05, w);
          float swell = smoothstep(0.16, 0.0, abs(fract(w * 1.7 - uTime * 0.16) - 0.5) - 0.02) * smoothstep(1.0, 0.25, w) * 0.55;
          float a = clamp(edge * 0.95 + swell * step(0.42, n + 0.15), 0.0, 1.0) * smoothstep(1.0, 0.8, vE) * (1.0 - smoothstep(0.0, 0.35, uStreet));
          gl_FragColor = vec4(vec3(0.93, 0.98, 1.0), a); }`,
    }) });
    const waves = new THREE.Mesh(g, this.kit.get("foam")!.main);
    waves.frustumCulled = false; waves.renderOrder = 1;
    s.group.add(waves);
  }

  /** 島上的軌道是貼著地面的帶子,車站是白色圓台 */
  private buildRails(s: Stage) {
    const pos: number[] = [], rail: number[] = [], tier: number[] = [], index: number[] = [];
    const strip = (l: XY[], id: number, wide: number, lift: number) => {
      const start = pos.length / 3;
      l.forEach((p, i) => {
        const a = l[Math.max(0, i - 1)], b = l[Math.min(l.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1;
        const level = this.tierAt(s, id, p);
        for (const side of [1, -1]) { tier.push(level); pos.push(p[0], lift, -p[1]); rail.push((-dy / d) * side * wide, (-dx / d) * side * wide, id, lift > 3.4 ? 1 : 0); }
        if (i) { const q = start + i * 2; index.push(q - 2, q - 1, q + 1, q - 2, q + 1, q); }
      });
    };
    s.blocks.forEach((b, id) => { for (const l of b.rails) if (l.length > 1) { strip(l, id, 1.7, 3.1); strip(l, id, 0.8, 3.6); } });
    if (index.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute("aRail", new THREE.Float32BufferAttribute(rail, 4));
      g.setAttribute("aTier", new THREE.Float32BufferAttribute(tier, 1));
      g.setIndex(index);
      this.put(s, "rail", g, {
        head: "attribute vec4 aRail; attribute float aTier; varying float vCore;",
        body: `vec4 st = isle(aRail.z); transformed.xz += aRail.xy * max(1.0, uUnit * 1.15) * (1.0 - st.y) * (1.0 - uStreet) * uClose;
          transformed.y = climb(st, aTier) * uExag + position.y * (1.0 + uUnit * 0.12) * (1.0 - uStreet); vCore = aRail.w;`,
      }, { head: "varying float vCore;", color: "diffuseColor.rgb = mix(vec3(0.86, 0.88, 0.88), vec3(0.035, 0.075, 0.11), vCore);" }, { cast: false, flat: false, twoSided: true });
    }
    const stops = s.blocks.flatMap((b, id) => b.stations.map((x) => ({ id, at: x.at, open: x.open })));
    if (stops.length) {
      const g = new THREE.InstancedBufferGeometry().copy(new THREE.CylinderGeometry(1, 1.12, 1, 20) as unknown as THREE.InstancedBufferGeometry);
      g.instanceCount = stops.length;
      g.setAttribute("aStop", new THREE.InstancedBufferAttribute(new Float32Array(stops.flatMap((x) => [x.at[0], -x.at[1], x.id, x.open ? 1 : 0])), 4));
      g.setAttribute("aTier", new THREE.InstancedBufferAttribute(new Float32Array(stops.map((x) => this.tierAt(s, x.id, x.at))), 1));
      this.put(s, "stop", g, {
        head: "attribute vec4 aStop; attribute float aTier; varying vec3 vP; varying float vOpen;",
        body: `vec4 st = isle(aStop.z); float r = max(2.6, uUnit * 3.6) * (1.0 - st.y) * (1.0 - uStreet) * uClose; vP = position; vOpen = aStop.w;
          transformed = vec3(aStop.x + position.x * r, climb(st, aTier) * uExag + 3.0 * (1.0 - uStreet) + (position.y + 0.5) * r * 0.42, aStop.y + position.z * r);`,
      }, { head: "varying vec3 vP; varying float vOpen;", color: "float rr = length(vP.xz); diffuseColor.rgb = mix(mix(vec3(0.35,0.42,0.46), vec3(0.03,0.07,0.10), vOpen), vec3(0.95), step(rr, 0.70) * step(0.49, vP.y));" }, { roughness: 0.6 });
    }
  }

  /** 島上某一點站在第幾階 */
  private tierAt(s: Stage, id: number, p: XY) {
    const land = s.lands[id]?.find((l) => inRing(p[0], p[1], l.shore));
    return land?.terrain.tierAt(p) ?? 1;
  }
  /** 跟 shader 的 climb 同一套:第 tier 階現在多高 */
  private climb(b: Block | null, tier: number) {
    const z = b?.z ?? 0, low = Math.min(tier * TIER * RISE, z);
    return low + (Math.min(z, FLAT) - low) * this.u.uStreet.value;
  }

  setStops(stops: Stop[]) { this.stops = stops; }
  /** 街道上的房子:每個有座標的建案。蓋三千多棟要一點時間,飛行途中先不動,等停下來或快到街道再換 */
  setTown(houses: TownHouse[]) { if (houses !== this.houses) { this.houses = houses; this.housesDue = true; } }

  /** 每個建案一棟。近一年成交夠多的案在島上就看得到,放大時從示意位置走到真正的位置;其他的到了街道才長出來 */
  private buildHomes(s: Stage, houses = this.houses) {
    for (const m of s.homeMeshes) { s.group.remove(m); m.geometry.dispose(); }
    const town = new Map(houses.map((h) => [refKey(h), h])), sea = s.blocks.length;
    const homes = s.blocks.flatMap((block, id) => block.projects.flatMap((p, i): Home[] => {
      const plot = block.plots[i];
      if (!plot || !p.at) return [];
      const key = refKey(p), t = town.get(key), at = t?.at ?? p.at;
      town.delete(key);
      return [{
        project: p, key, block, id, price: p.price, deals: p.deals, fresh: true, at, tier: this.tierAt(s, id, at), plot, step: this.tierAt(s, id, plot),
        town: !houses.length || t != null, tag: `${p.price}`, text: t?.text ?? `${p.price}`, tone: t?.tone ?? "plain",
      }];
    }));
    for (const [key, p] of town) {
      let id = s.where.get(key);
      if (id == null) {
        id = s.blocks.findIndex((b) => !b.far && p.at[0] >= b.box[0] && p.at[0] <= b.box[2] && p.at[1] >= b.box[1] && p.at[1] <= b.box[3] && onLand(p.at, b.rings));
        s.where.set(key, id);
      }
      const tier = id < 0 ? 1 : this.tierAt(s, id, p.at);
      homes.push({ project: p, key, block: s.blocks[id] ?? null, id: id < 0 ? sea : id, price: p.price, deals: p.deals, fresh: p.fresh, at: p.at, tier, plot: null, step: tier, town: true, tag: "", text: p.text, tone: p.tone });
    }
    s.homes = homes; s.houses = houses;
    s.homeMeshes = this.raiseHomes(s, homes);
  }

  /** 全部同一個模型、同樣大小、同樣顏色:價格是地形在講,房子只表示這裡有一個建案 */
  private raiseHomes(s: Stage, homes: Home[]): THREE.Mesh[] {
    if (!homes.length) return [];
    const at = new Float32Array(homes.flatMap((h, i) => [h.at[0], -h.at[1], h.id, i]));
    const plot = new Float32Array(homes.flatMap((h) => { const p = h.plot ?? h.at; return [p[0], -p[1], h.step, h.plot ? 1 : 0]; }));
    const tier = new Float32Array(homes.flatMap((h) => [h.tier, h.town ? 1 : 0]));
    const instance = (base: THREE.BufferGeometry) => {
      const g = new THREE.InstancedBufferGeometry().copy(base as unknown as THREE.InstancedBufferGeometry);
      g.instanceCount = homes.length;
      g.setAttribute("aAt", new THREE.InstancedBufferAttribute(at, 4));
      g.setAttribute("aPlot", new THREE.InstancedBufferAttribute(plot, 4));
      g.setAttribute("aTier", new THREE.InstancedBufferAttribute(tier, 2));
      return g;
    };
    const f = (v: number) => v.toFixed(3), size = `vec3(${f(HOUSE.w)}, ${f(HOUSE.h)}, ${f(HOUSE.d)})`;
    const head = "attribute vec4 aAt; attribute vec4 aPlot; attribute vec2 aTier; varying vec3 vL; varying vec3 vN; varying float vHome; varying float vMist;";
    // 跟 label() 裡算牌子位置的是同一套:示意位置 → 真正的位置
    const stand = `vec4 st = isle(aAt.z); vN = normal; vHome = aAt.w; vMist = st.y;
      float wide = mix(uUnit * uHouse * uClose * aPlot.w * (1.0 - st.y * 0.6), max(${f(LOT)}, uUnit * ${f(LOT_PX)}) * aTier.y, uStreet);
      vec2 spot = mix(aPlot.xy, aAt.xy, uStreet); float up = mix(climb(st, aPlot.z), climb(st, aTier.x), uStreet);
      const float cs = ${f(Math.cos(HOUSE.turn))}, sn = ${f(Math.sin(HOUSE.turn))}; vec3 lp = vL * wide; lp.xz = mat2(cs, sn, -sn, cs) * lp.xz;
      transformed = vec3(spot.x, up * uExag + 1.6 * (1.0 - uStreet), spot.y) + lp;`;
    const vary = "varying vec3 vL; varying vec3 vN; varying float vHome; varying float vMist; uniform float uMarked; uniform float uLit;";
    const picked = "max(step(abs(vHome - uMarked), 0.5), step(abs(vHome - uLit), 0.5) * 0.65)";

    const walls = this.put(s, "wall", instance(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)), { head, body: `vL = position * ${size}; ${stand}` }, {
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
        diffuseColor.rgb = haze(body, vMist);`,
    }, { roughness: 0.72, flat: false });
    const roofs = this.put(s, "roof", instance(new THREE.ConeGeometry(0.7072, 1, 4, 1).rotateY(Math.PI / 4).translate(0, 0.5, 0)), {
      head, body: `vL = position * vec3(${f(HOUSE.w * 1.2)}, ${f(HOUSE.roof)}, ${f(HOUSE.d * 1.2)}) + vec3(0.0, ${f(HOUSE.h)}, 0.0); ${stand}`,
    }, { head: vary, color: "diffuseColor.rgb = haze(vec3(0.72, 0.10, 0.05) * (0.86 + 0.2 * step(0.5, fract((vL.y - 0.96) * 14.0))), vMist);" }, { roughness: 0.8 });
    return [walls, roofs];
  }

  /** 樹:長在草地上,越便宜的地方越密;岩石上只剩零星幾棵,雪線以上沒有。grove=登島時另外種的那一片,跟著登島的程度長大 */
  private *plant(s: Stage, blocks: Block[], many: number, least: number, seed: number, girth: number, grove: boolean): Generator<void, THREE.Mesh | null> {
    const trees: number[] = [], kinds: number[] = [];
    const total = blocks.reduce((sum, b) => sum + b.area, 0);
    for (const b of blocks) {
      const id = s.blocks.indexOf(b);
      const next = random(hash(b.key) ^ seed), want = Math.max(least, Math.round((b.area / total) * many));
      const tall = Math.max(2.4, Math.min(16, Math.sqrt(b.area) * girth)) * (b.far ? 2.2 : 1);
      for (let i = 0, tries = 0; i < want && tries < want * 5; tries++) {
        if (tries % 60 === 59) yield;
        const x = b.box[0] + next() * (b.box[2] - b.box[0]), y = b.box[1] + next() * (b.box[3] - b.box[1]);
        if (!onLand([x, y], b.rings) || !onLand([x + tall, y], b.rings) || !onLand([x - tall, y], b.rings) || !onLand([x, y - tall], b.rings) || !onLand([x, y + tall], b.rings)) continue;
        if (b.plots.some((p) => p != null && Math.hypot(p[0] - x, p[1] - y) < Math.max(3.6, b.gap * 0.7) * 0.8)) continue;
        // 成叢:用低頻雜訊決定哪裡長得密
        if (Math.sin(x * 0.05 + id) * Math.cos(y * 0.043 + id * 2.1) + next() * 1.3 < 0.25) continue;
        trees.push(x, -y, id, tall * (0.65 + next() * 0.8)); kinds.push(next(), next(), this.tierAt(s, id, [x, y])); i++;
      }
    }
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
    const grow = grove ? "uGrove" : "uTrees";
    return this.put(s, grove ? "grove" : "tree", g, {
      head: `attribute vec4 aTree; attribute vec3 aKind; varying float vY; varying float vK; varying float vLush; varying float vMist; uniform float ${grow};`,
      body: `vec4 st = isle(aTree.z); float e = worth(st, aKind.z), grass = grassy(e);
        float lush = e < 0.5 ? 0.16 : max(grass * mix(1.0, 0.5, clamp(e / ${GRASS[0].toFixed(1)}, 0.0, 1.0)), 0.08 * step(e, 130.0)); vLush = lush; vK = aKind.y; vY = position.y; vMist = st.y;
        float s = aTree.w * smoothstep(0.0, 0.12, lush - aKind.x * 0.98) * (1.0 - uStreet) * smoothstep(aKind.y * 0.5, aKind.y * 0.5 + 0.5, ${grow});
        transformed = vec3(aTree.x + position.x * s, climb(st, aKind.z) * uExag + 1.6 * (1.0 - uStreet) + position.y * s * (1.0 + aKind.y * 0.4), aTree.y + position.z * s);`,
    }, {
      head: "varying float vY; varying float vK; varying float vLush; varying float vMist;",
      color: `vec3 leaf = mix(vec3(0.045, 0.19, 0.075), vec3(0.17, 0.34, 0.08), vK); leaf = mix(leaf, vec3(0.42, 0.36, 0.08), step(0.93, vK));
        leaf = mix(vec3(0.16, 0.23, 0.20), leaf, smoothstep(0.15, 0.6, vLush));
        diffuseColor.rgb = haze(vY < 0.2 ? vec3(0.20, 0.12, 0.07) : leaf * (0.72 + vY * 0.42), vMist);`,
    });
  }

  /** 登上的島另外種一片密林,近看才有質感;離島後等它縮回去再拆掉 */
  private thicken(b: Block | null) {
    const s = this.stage!;
    if (s.grove) { s.group.remove(s.grove); s.grove.geometry.dispose(); s.grove = null; }
    this.u.uGrove.value = 0;
    if (!b || b.far) return;
    const many = this.light ? 260 : 620, job = this.plant(s, [b], many, many, 0x9e37, 0.042, true);
    for (;;) { const step = job.next(); if (step.done) { s.grove = step.value; break; } }
  }

  /** 每座島目前的高度與單價寫進貼圖 */
  private fillTable(input: SceneInput) {
    const s = this.stage!;
    s.blocks.forEach((b, i) => {
      const lit = this.hover && "area" in this.hover && this.hover.area === b.key && b !== this.landed;
      s.table.set([b.z, s.mist[i], s.shade[i], lit ? 1 : 0], i * 4);
    });
    s.data.needsUpdate = true;
    const find = (p: ProjectRef | null | undefined) => (p ? s.homes.findIndex((h) => h.key === refKey(p)) : -1);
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
    else if (was && !this.home && zoomOf(this.goal.w / was) >= STREET_ZOOM - STREET_SLACK) {   // 看街道(或正要飛過去)時欄位開合,只多看或少看一點,比例尺不變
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
    else if (this.home) this.soar = true;
  }
  private pad = { right: 0, bottom: 0 };
  private padTo = { right: 0, bottom: 0 };
  private padPace = { right: 0, bottom: 0 };
  private get shift(): XY { return [this.pad.right / 2, this.pad.bottom / 2 - this.size.h * 0.06]; }   // 中心略往下,上方留給高的島
  /** 這張圖自己的島(不含遠景的縣市) */
  private get mine() { return this.blocks.filter((b) => !b.far); }
  /** 整片海:有標價的島剛好都入鏡 */
  private seaView(some = this.mine): Camera {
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

  /** 直接出現在某個地方(從網址還原);畫布還沒有尺寸就先記著 */
  jump(at: { lng: number; lat: number; zoom: number }) {
    this.start = at;
    if (!this.size.w) return;
    this.start = null;
    const [x, y] = toXY(at.lng, at.lat), k = this.geo.scale;
    this.fly({ x: x / k, y: y / k, w: this.widthAt(at.zoom) });
    this.cam = { ...this.goal }; this.soar = false; this.flight = null;
  }
  /** 飛到某個地點上空 */
  approach(at: XY, zoom: number) { const k = this.geo.scale; this.fly({ x: at[0] / k, y: at[1] / k, w: this.widthAt(Math.max(zoom, this.zoomAt(this.goal.w))) }); }
  /** 把某一個縣市收進畫面;它在另一張圖上的話,換圖之後會重新對準 */
  frame(city: string) {
    const some = this.blocks.filter((b) => b.city === city);
    if (some.length) this.fly(this.seaView(some));
    this.framing = city;
  }
  /** 退到看得見整張圖;outward=退到看得見全台,接著版面會換成全台那張 */
  overview(outward = false) {
    this.landed = null; this.offshore = null; this.halt(); this.fitted = false; this.refit = false; this.framing = null;
    this.home = true; this.outward = outward && this.geo.scale === 1; this.soar = true;
  }

  private clamp(c: Camera): Camera {
    const r = this.stage?.range ?? this.geo.box;
    return { x: Math.max(r[0], Math.min(r[2], c.x)), y: Math.max(r[1], Math.min(r[3], c.y)), w: Math.max(this.floor, Math.min(this.ceil, c.w)) };
  }
  /** 飛過去 */
  private fly(view: Camera) {
    this.anchor = null; this.drift = null; this.fitted = false; this.refit = false; this.home = false; this.outward = false; this.framing = null;
    this.goal = this.clamp(view); this.soar = true;
  }
  private halt() { this.anchor = null; this.drift = null; }
  /** 手碰到地圖:不管正在飛還是在滑,都停在當下 */
  grab() {
    if (this.flight || this.soar) { this.goal = { ...this.cam }; this.home = false; this.outward = false; this.fitted = false; }
    this.flight = null; this.soar = false; this.framing = null; this.halt();
  }

  /** 登島:飛到整座島剛好入鏡;傳 null 離島,回到原本的海面 */
  private visit(key: string | null) {
    if ((this.landed?.key ?? null) === key) return;
    const b = key == null ? null : this.blocks.find((x) => x.key === key);
    if (b === undefined) return;                       // 在另一張圖上,換圖後會再叫一次
    if (!b) { this.leave(); return; }
    const street = this.goal.w > 0 && this.zoomAt(this.goal.w) >= STREET_ZOOM;   // 0=還沒開場,由網址直接登島
    this.offshore ??= street ? { x: b.cx, y: b.cy, w: OFFING } : this.home ? "home" : { ...this.goal };
    this.landed = b; this.refit = true; this.thicken(b);
  }
  /** 離島或離開街道,退回看得到一整片海的高度 */
  leave() {
    this.landed = null; this.turnTo = 0;
    if (this.offshore === "home") this.overview();
    else this.fly(this.offshore ?? (this.goal.w < OFFING ? { x: this.cam.x, y: this.cam.y, w: OFFING } : this.goal));
    this.offshore = null;
  }
  private fitWidth(b: Block) {
    const W = this.size.w - this.padTo.right, H = this.size.h - this.padTo.bottom;
    return this.reach / Math.min((W * 0.8) / (b.box[2] - b.box[0]), (H * 0.66) / ((b.box[3] - b.box[1]) * 0.66));
  }
  private fitLanded() {
    const b = this.landed;
    if (!b) { this.refit = false; return; }
    this.fly({ x: (b.box[0] + b.box[2]) / 2, y: (b.box[1] + b.box[3]) / 2, w: this.fitWidth(b) });
    this.fitted = true;
  }

  /** 島畫得比真正的轄區小一圈,走在兩座島中間時算最近的那座;離得太遠(真的在海上、山裡)就不算 */
  private nearest([x, y]: XY): Block | null {
    let best: Block | null = null, near = SHORE_REACH;
    for (const b of this.mine) {
      if (Math.hypot(Math.max(b.box[0] - x, 0, x - b.box[2]), Math.max(b.box[1] - y, 0, y - b.box[3])) >= near) continue;
      for (const r of b.rings) r.forEach((p, i) => {
        const q = r[(i + 1) % r.length], dx = q[0] - p[0], dy = q[1] - p[1], t = Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / (dx * dx + dy * dy || 1)));
        const d = Math.hypot(p[0] + dx * t - x, p[1] + dy * t - y);
        if (d < near) { near = d; best = b; }
      });
    }
    return best;
  }

  /** 鏡頭停下來了:走到哪座島就算登上哪座島,退得夠遠就算回到海上。回報給版面 */
  settle(): View {
    const zoom = this.zoomAt(this.cam.w), here: XY = [this.cam.x, this.cam.y];
    if (this.streets && !this.fitted) {
      const inside = (b: Block) => !b.far && here[0] >= b.box[0] && here[0] <= b.box[2] && here[1] >= b.box[1] && here[1] <= b.box[3] && onLand(here, b.rings);
      if (this.inland && !(this.landed && inside(this.landed))) {
        const b = this.blocks.find(inside) ?? this.nearest(here);
        if (b) { this.offshore ??= { x: b.cx, y: b.cy, w: OFFING }; this.landed = b; this.thicken(b); }
      } else if (this.landed && !this.inland && this.cam.w > this.fitWidth(this.landed) * 2) {
        this.landed = null; this.offshore = null;
      }
    }
    const W = this.size.w - this.pad.right, H = this.size.h - this.pad.bottom;   // 只算沒被面板蓋住的地方
    const corners = [[0, 0], [W, 0], [0, H], [W, H]].map(([px, py]) => { const [gx, gy] = this.ground(px, py, this.cam.w); return toLngLat(here[0] + gx, here[1] + gy); });
    const lngs = corners.map((c) => c[0]), lats = corners.map((c) => c[1]), [lng, lat] = toLngLat(...here);
    return { lng, lat, zoom, bounds: [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)], streets: this.inland, area: this.landed?.key ?? null, ...this.crossing(here) };
  }
  /** 該換一張圖了嗎:全台圖上某一帶已經佔滿畫面、或在一帶裡走到別的縣市 → 換進那一帶;在一帶裡縮到底 → 換回全台 */
  private crossing([x, y]: XY): Pick<View, "into" | "out"> {
    const stay = { into: null, out: false };
    if (!this.streets || this.job || this.waiting) return stay;
    const gap = (b: Block) => Math.hypot(Math.max(b.box[0] - x, 0, x - b.box[2]), Math.max(b.box[1] - y, 0, y - b.box[3]));
    if (this.geo.scale === 1) {
      if (!this.home && !this.landed && this.cam.w >= this.ceil * 0.97) return { into: null, out: true };
      const over = (b: Block) => gap(b) === 0 && onLand([x, y], b.rings);
      const away = this.home || this.landed || this.mine.some(over) ? null : this.blocks.find((b) => b.far && over(b));
      return { into: (away && cityByName(away.city)?.map) ?? null, out: false };
    }
    const nearest = this.blocks.reduce<Block | null>((a, b) => (!a || gap(b) < gap(a) || (gap(b) === gap(a) && b.area < a.area) ? b : a), null);
    const map = nearest && cityByName(nearest.city)?.map;
    if (!map) return stay;
    return { into: this.cam.w <= this.wholeBox(this.blocks.filter((b) => cityByName(b.city)?.map === map).map((b) => b.box)).w * 0.9 ? map : null, out: false };
  }
  /** 街道圖載到哪裡了;看島的時候一律是 off */
  get streetStatus(): StreetStatus { return this.tide > 0 && this.streets ? this.streets.status : "off"; }

  /** 畫面寬 w 時的俯角:越近越平視,看得到房子的立面 */
  private pitchAt(w: number) {
    // 全台那張縮小了 8 倍,要照真正的寬度算,換圖時才不會突然變俯角
    const p = 0.93 - Math.max(0, Math.min(1, Math.log(4200 / (w * this.geo.scale)) / Math.log(4200 / 260))) * 0.27;
    // 看街道時再抬高一點,路名才不會被壓扁
    return this.streets ? p + (1 - p) * smooth(...OVERHEAD, this.zoomAt(w)) : p;
  }
  /** 螢幕上的點落在高度 h 的水平面的哪裡(相對鏡頭中心);不給就是海平面 */
  private ground(px: number, py: number, w: number, h = 0): XY {
    const { w: W, h: H } = this.size, p = this.pitchAt(w), a = this.azimuth, tan = Math.tan((FOV * Math.PI) / 360);
    const far = ((H * w) / this.reach) / 2 / tan;
    const [sx, sy] = this.shift;
    const nx = (((px + sx) / W) * 2 - 1) * (W / H) * tan, ny = (1 - ((py + sy) / H) * 2) * tan;
    // 沿視線往下走到 y=0:右方向 r、前方向 f(地面分量)
    const down = Math.sin(p) - ny * Math.cos(p), t = (far * Math.sin(p) - h) / Math.max(0.12, down);
    const right = nx * t, ahead = (Math.cos(p) + ny * Math.sin(p)) * t - far * Math.cos(p);
    return [right * Math.cos(a) - ahead * Math.sin(a), right * Math.sin(a) + ahead * Math.cos(a)];
  }

  /** 縮放時釘在畫面 (px, py) 的東西;at 給高度倍數,回傳它的位置與高度 */
  private anchor: { px: number; py: number; at: (exag: number) => [x: number, y: number, h: number] } | null = null;
  /** 滑鼠底下是什麼就釘住什麼。島是立體的,只看海平面的話,指著山頂會鑽進它背後的海裡 */
  private pin(px: number, py: number): typeof this.anchor {
    const hit = this.signAt(px, py) ?? this.doorAt(px, py), s = this.stage!, e = this.u.uExag.value;
    const hold = (at: (exag: number) => [number, number, number]) => { const [x, y, h] = at(e), p = this.at(x, y, h); return { px: p.x, py: p.y, at }; };
    if (hit && "area" in hit) {
      const b = this.blocks.find((o) => o.key === hit.area);
      if (b) return hold((k) => [b.cx, b.cy, this.climb(b, Infinity) * k]);
    } else if (hit) {
      const o = s.homes.find((h) => h.key === refKey(hit.project));
      if (o) return hold((k) => this.stand(o, k));
    }
    const land = this.strike(px, py, true);
    if (land) { const { b, x, y } = land, tier = this.tierAt(s, this.blocks.indexOf(b), [x, y]); return { px, py, at: (k) => [x, y, this.climb(b, tier) * k] }; }
    const [gx, gy] = this.ground(px, py, this.cam.w), x = this.cam.x + gx, y = this.cam.y + gy;
    return { px, py, at: () => [x, y, 0] };
  }
  /** 一棟房子現在站在哪裡、多高。跟 raiseHomes 的 shader 同一套:示意位置 → 真正的位置 */
  private stand(h: Home, exag: number): [number, number, number] {
    const v = this.u.uStreet.value, from = h.plot ?? h.at, mix = (a: number, b: number) => a + (b - a) * v;
    return [mix(from[0], h.at[0]), mix(from[1], h.at[1]), mix(this.climb(h.block, h.step), this.climb(h.block, h.tier)) * exag + 1.6 * (1 - v)];
  }
  /** 滾輪與兩指縮放:緊跟著手,游標底下的東西全程留在原處 */
  zoom(factor: number, px: number, py: number) {
    if (this.flight || this.soar) this.grab();
    if (!this.stage) return;
    this.anchor = this.pin(px, py);
    this.drift = null; this.fitted = false; this.refit = false; this.home = false; this.outward = false; this.framing = null;
    this.goal.w = Math.max(this.floor, Math.min(this.ceil, this.goal.w * factor));
  }
  /** 按鈕縮放:原地升降一段 */
  nudge(factor: number) { this.fly({ ...this.goal, w: this.goal.w * factor }); }
  pan(px: number, py: number, dx: number, dy: number) {
    const a = this.ground(px, py, this.cam.w), b = this.ground(px + dx, py + dy, this.cam.w), w = this.goal.w;
    const { drift } = this, to = this.clamp({ x: this.cam.x + a[0] - b[0], y: this.cam.y + a[1] - b[1], w });
    this.flight = null; this.soar = false; this.anchor = null; this.fitted = false; this.refit = false; this.home = false; this.outward = false; this.framing = null;
    this.goal = to; this.cam.x = to.x; this.cam.y = to.y; this.drift = drift;
  }
  /** 放手:照放手時的速度(px/ms)繼續滑一段 */
  fling(vx: number, vy: number) {
    const v = Math.hypot(vx, vy), most = 3.2;
    if (v > 0.12) this.drift = v > most ? { x: (vx / v) * most, y: (vy / v) * most } : { x: vx, y: vy };
  }
  turn(by: number) { this.turnTo += by; }

  /** 往目標走一步;回傳還有沒有在動。dt=Infinity 直接到位(減少動態效果) */
  step(dt: number): boolean {
    const s = this.stage;
    if (!s) return true;
    if (this.refit) this.fitLanded();
    if (this.home && this.size.w) { this.anchor = null; this.goal = this.outward ? this.wholeBox(s.blocks.map((b) => b.box)) : this.seaView(); }
    if (!this.goal.w) return true;
    if (!this.cam.w) { this.cam = { ...this.goal }; this.soar = false; }   // 第一次有目標:直接從那裡開場(整片海,或網址指定的那座島)
    const calm = !Number.isFinite(dt), ease = (ms: number) => (calm ? 1 : 1 - Math.exp(-dt / ms));
    let moving = false;
    // 走近到看街道的距離就退潮,退遠了再漲回來。照時間走、不照遠近走,才不會停在一半
    // 要退回海上時早一點漲,拉遠之後才不會還是滿街的牌子
    const edge = STREET_ZOOM - (this.inland ? STREET_SLACK : 0), here = this.zoomAt(this.cam.w), streets = this.streets != null && s.geo.scale === 1;
    this.inland = streets && (this.zoomAt(this.goal.w) >= edge ? here >= edge : this.inland && here > STREET_ZOOM + EARLY_FLOOD);
    const ebbed = this.inland ? 1 : 0;
    if (calm || this.tide < 0) this.tide = ebbed;
    else if (this.tide !== ebbed) { this.tide = Math.max(0, Math.min(1, this.tide + (ebbed ? dt : -dt) / TIDE_MS)); moving = true; }
    this.u.uStreet.value = smooth(0, 1, this.tide);
    const toward = (now: number, to: number, ms: number, near: number) => {
      if (Math.abs(to - now) <= near) return to;
      moving = true; return now + (to - now) * ease(ms);
    };

    // 飛行:起步慢、中途快、降落慢;飛到一半改去別的地方就從當下的位置與速度接著飛
    if (this.soar) {
      this.soar = false;
      const { cam, goal } = this, far = Math.abs(Math.log(goal.w / cam.w)) > 0.01 || Math.hypot(goal.x - cam.x, goal.y - cam.y) > cam.w * 0.004;
      this.flight = far && !calm ? new Flight({ ...cam }, { ...goal }, this.flight) : null;
    }
    if (this.flight) {
      this.cam = this.flight.step(dt); moving = true;
      if (this.flight.done >= 1) this.flight = null;
    } else {
      if (this.drift) {
        const keep = calm ? 0 : Math.exp(-dt / DRIFT_MS), run = DRIFT_MS * (1 - keep), d = this.drift, { x, y } = this.cam;
        this.pan(this.size.w / 2, this.size.h / 2, d.x * run, d.y * run);
        d.x *= keep; d.y *= keep; moving = true;
        if (Math.hypot(d.x, d.y) < 0.015 || (this.cam.x === x && this.cam.y === y)) this.drift = null;
      }
      // 縮放用等比例逼近,遠近都一樣順
      this.cam.w *= Math.pow(this.goal.w / this.cam.w, ease(this.anchor ? 80 : 170));
      if (Math.abs(this.goal.w / this.cam.w - 1) > 0.002) moving = true; else this.cam.w = this.goal.w;
      if (this.anchor) {
        const { px, py, at } = this.anchor, [x, y, h] = at(this.exagAt(this.cam.w)), [gx, gy] = this.ground(px, py, this.cam.w, h), to = this.clamp({ x: x - gx, y: y - gy, w: this.goal.w });
        this.goal.x = this.cam.x = to.x; this.goal.y = this.cam.y = to.y;
        if (Math.abs(this.goal.w / this.cam.w - 1) <= 0.002 && (this.tide === 0 || this.tide === 1)) this.anchor = null;   // 島還在沉的時候也要釘住,不然畫面會滑一下
      }
      for (const c of ["x", "y"] as const) this.cam[c] = toward(this.cam[c], this.goal[c], 170, this.goal.w / 5000);
    }
    // 面板開合:用彈簧推,起步與停下都不突兀
    for (const side of ["right", "bottom"] as const) {
      const gap = this.pad[side] - this.padTo[side];
      if (calm || (Math.abs(gap) < 0.4 && Math.abs(this.padPace[side]) < 0.01)) { this.pad[side] = this.padTo[side]; this.padPace[side] = 0; continue; }
      const k = 1 / 85, push = Math.exp(-k * dt), pull = (this.padPace[side] + k * gap) * dt;
      this.pad[side] = this.padTo[side] + (gap + pull) * push; this.padPace[side] = (this.padPace[side] - k * pull) * push; moving = true;
    }
    this.azimuth = toward(this.azimuth, this.turnTo, 170, 0.002);

    const street = this.inland, landed = street ? null : this.landed;
    s.blocks.forEach((b, i) => {
      b.z = toward(b.z, targetHeight(b, landed?.key), 230, 0.08);
      s.shade[i] = toward(s.shade[i], b.price ?? 0, 260, 0.2);
      s.mist[i] = toward(s.mist[i], landed && b !== landed ? ASIDE_MIST : b.far && !street ? FAR_MIST : 0, 230, 0.01);
    });
    this.ashore = toward(this.ashore, this.landed ? 1 : 0, 230, 0.01);
    this.u.uTrees.value = toward(this.u.uTrees.value, s.planted ? 1 : 0, 260, 0.02);
    if (this.ghost) { this.ghost.alpha = calm ? 0 : this.ghost.alpha - dt / GHOST_MS; if (this.ghost.alpha <= 0) this.ghost = null; moving = true; }
    this.u.uGrove.value = toward(this.u.uGrove.value, this.landed ? 1 : 0, this.landed ? 420 : 140, 0.02);
    if (!this.landed && s.grove && this.u.uGrove.value === 0) this.thicken(null);
    if (this.streets) this.u.uMapOn.value = toward(this.u.uMapOn.value, this.streets.status === "ready" ? 1 : 0, 170, 0.01);

    // 地形拉高幾倍跟遠近有關;換圖、登島時算出來的倍數會跳,所以一律慢慢接過去。
    // 島很小的時候(生活圈)整體壓矮,不然窄窄一塊拉高就成了石柱;靠近了再恢復
    const unit = this.cam.w / this.reach, k = 1 / unit / REF_SCALE, squat = s.small ? 1 - 0.5 * smooth(0.8, 3, unit) : 1;
    const rise = Math.pow(k, k < 1 ? 0.6 : 0.1 + 0.1 * this.ashore) * squat;
    this.rise = this.rise ? toward(this.rise, rise, 200, 0.004) : rise;

    if (this.housesDue && (!this.flight || this.zoomAt(this.cam.w) > STREET_ZOOM - 0.8)) { this.housesDue = false; this.buildHomes(s); moving = true; }
    return moving;
  }

  /** 畫面寬 w 時,地形的高度要乘幾倍 */
  private exagAt(w: number) {
    return ((this.rise * w) / this.reach / Math.cos(this.pitchAt(w))) * (1 - this.u.uStreet.value * 0.9);
  }
  private aim() {
    const { w: W, h: H } = this.size, unit = this.cam.w / this.reach;
    this.pitch = this.pitchAt(this.cam.w);
    this.u.uUnit.value = unit;
    // 軌道、車站、房子靠近了才出現;登島時一定要看得到
    this.u.uClose.value = Math.max(this.ashore, 1 - smooth(2, 3.2, unit));
    this.u.uHouse.value = Math.max(housePx(unit), 15 * this.ashore) * (this.streets ? 1 : 1.5);   // 建案頁的島比較小張,房子放大一點
    this.u.uExag.value = this.exagAt(this.cam.w);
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
  /** 鏡頭在 cam 時看得到的地面(以鏡頭方向為準的長方形),拿去畫街道 */
  private shot(cam: Camera): Shot {
    const { w: W, h: H } = this.size, unit = cam.w / this.reach, a = this.azimuth, c = Math.cos(a), s = Math.sin(a);
    const seen = [[0, 0], [W, 0], [0, H], [W, H]].map(([px, py]) => { const [x, y] = this.ground(px, py, cam.w); return [x * c + y * s, y * c - x * s]; });
    const right = Math.max(...seen.map((p) => Math.abs(p[0]))), near = Math.min(...seen.map((p) => p[1])), far = Math.max(...seen.map((p) => p[1])), mid = (near + far) / 2;
    return { x: cam.x - mid * s, y: cam.y + mid * c, unit, turn: a, w: (right * 2) / unit, h: (far - near) / unit };
  }

  /** still=true 只讓海浪動,地形、陰影、標籤都不重算 */
  render(now: number, input: SceneInput, still: boolean) {
    if (!this.size.w || !this.size.h || !this.stage) return;
    this.u.uTime.value = (now / 1000) % 3600;
    if (!still) {
      this.aim();
      const pose = [this.cam.x, this.cam.y, this.cam.w, this.azimuth, this.size.w, this.size.h, this.pad.right, this.pad.bottom].join();
      if (pose !== this.pose) { this.pose = pose; this.movedAt = now; }
      if (this.streets && this.geo.scale === 1) {
        // 要飛去街道時先畫目的地那一張,降落時街道已經在那裡;不必一路重畫沿途
        const ahead = this.flight != null && this.zoomAt(this.goal.w) >= STREET_ZOOM;
        // 快走到街道了就先畫,退潮時街道才已經在那裡
        if (ahead || this.tide > 0 || this.zoomAt(this.goal.w) > STREET_ZOOM - 0.4) this.streets.want(this.shot(ahead ? this.goal : this.cam), ahead || now - this.movedAt > 90, now);
      }
      this.fillTable(input);
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.renderer.render(this.scene, this.camera);
    if (!still) this.label(input, now);
  }
  /** 使用者停下來看的時候,先準備接下來可能用到的東西 */
  idle(now: number) {
    if (now - this.movedAt < 350 || this.job || this.waiting) return;
    this.warm();
    if (now - this.movedAt > 1400 && this.geo.scale === 1) this.streets?.warm(this.shot(this.cam));
  }

  // ── 點擊 ──

  private signAt(px: number, py: number): Hit | null {
    // 指著的那塊畫在最上面,先看它;其他牌子不會因為滑鼠移過來而換位置
    const top = this.signs.get(hitKey(this.hover)), live = (t: Sign) => t.hit && t.seen === this.frameNo && within(px, py, t.rect, 4);
    if (top && live(top)) return top.hit!;
    for (const t of this.signs.values()) if (live(t)) return t.hit!;
    return null;
  }
  private doorAt(px: number, py: number): Hit | null {
    return this.doors.filter((d) => within(px, py, d.rect, 3)).sort((a, b) => a.depth - b.depth)[0]?.hit ?? null;
  }
  /** 視線由上往下穿過每座島的柱體,最先碰到的就是點到的島。fine=要碰到真正的梯田表面,不是整根柱子 */
  private strike(px: number, py: number, fine = false): { b: Block; x: number; y: number } | null {
    const { w: W, h: H } = this.size, v = new THREE.Vector3((px / W) * 2 - 1, 1 - (py / H) * 2, 0.5).unproject(this.camera);
    const o = this.camera.position, d = v.sub(o).normalize(), exag = this.u.uExag.value;
    if (d.y >= 0) return null;
    let best: { b: Block; x: number; y: number } | null = null, near = Infinity;
    for (const [id, b] of this.blocks.entries()) {
      const top = this.climb(b, Infinity) * exag, t0 = (top - o.y) / d.y, t1 = -o.y / d.y;
      const steps = Math.max(1, Math.ceil(((t1 - t0) * Math.hypot(d.x, d.z)) / Math.max(3, Math.sqrt(b.area) * 0.06)));
      for (let i = 0; i <= steps; i++) {
        const t = t0 + ((t1 - t0) * i) / steps;
        if (t >= near) break;
        const x = o.x + d.x * t, y = -(o.z + d.z * t);
        if (x < b.box[0] || x > b.box[2] || y < b.box[1] || y > b.box[3] || !b.rings.some((r) => inRing(x, y, r))) continue;
        if (fine && o.y + d.y * t > this.climb(b, this.tierAt(this.stage!, id, [x, y])) * exag + 1e-3) continue;
        near = t; best = { b, x, y }; break;
      }
    }
    return best;
  }
  hit(px: number, py: number): Hit | null {
    const thing = this.signAt(px, py) ?? this.doorAt(px, py);
    if (thing) return thing;
    if (this.inland) return null;   // 走在街上時,點地面不該被帶去別座島
    const land = this.strike(px, py)?.b;
    return land && land !== this.landed ? { area: land.key } : null;
  }
  point(hit: Hit | null) {
    if (hitKey(this.hover) === hitKey(hit)) return false;
    this.hover = hit;
    return true;
  }

  // ── 標籤 ──

  private wide(text: string, size: number) {
    const key = `${size}|${text}`, known = this.widths.get(key);
    if (known != null) return known;
    if (this.widths.size > 6000) this.widths.clear();
    this.overlay.font = `700 ${size}px ${FONT}`;
    const w = this.overlay.measureText(text).width;
    this.widths.set(key, w);
    return w;
  }

  private label(input: SceneInput, now: number) {
    const g = this.overlay, { w: W, h: H } = this.size, dpr = this.renderer.getPixelRatio();
    if (g.canvas.width !== Math.round(W * dpr) || g.canvas.height !== Math.round(H * dpr)) { g.canvas.width = Math.round(W * dpr); g.canvas.height = Math.round(H * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.textAlign = "center"; g.textBaseline = "middle"; g.lineJoin = "round";
    if (this.ghost) {
      const { image, x, y, at, unit, alpha } = this.ghost, k = unit / this.u.uUnit.value, p = this.at(at[0], at[1], 0);
      g.globalAlpha = alpha * alpha * (3 - 2 * alpha); g.drawImage(image, p.x - x * k, p.y - y * k, W * k, H * k); g.globalAlpha = 1;
    }
    this.doors = [];
    const exag = this.u.uExag.value, unit = this.u.uUnit.value, taken: Rect[] = [...this.covered], frame = ++this.frameNo;
    const dt = Math.min(64, now - this.labelAt), turn = 1 - Math.exp(-dt / 65), hoverKey = hitKey(this.hover);
    this.labelAt = now; this.fading = false;
    const steering = now - this.movedAt < 220;
    const shown = (id: string) => (this.signs.get(id)?.alpha ?? 0) > 0.3;
    const order: Sign[] = [];
    let over: Sign | null = null;
    /** 立牌:白底字牌+一根細桿插在 (footX, foot)。aside=原位擠不下時可以往旁邊挪,用斜桿連回島上 */
    const sign = (id: string, text: string, footX: number, foot: number, o: { size: number; bg?: string; fg: string; hit?: Hit; pole?: number; halo?: string; aside?: boolean }) => {
      const w = this.wide(text, o.size) + (o.bg ? 14 : 6), h = o.size * 1.64, pole = o.pole ?? 0, was = this.signs.get(id);
      const free = ([x, y]: XY, spare = 0): boolean => x - w / 2 >= 4 && x + w / 2 <= W - 4 && y - h / 2 >= 4 && y + h / 2 <= H - 4
        && !taken.some((t) => clash([x - w / 2 - spare, y - h / 2 - spare, w + spare * 2, h + spare * 2], t));
      const home: XY = [footX, foot - pole - h / 2], out = w / 2 + 16;
      const spots = [home, ...(o.aside ? ASIDE.map(([dx, dy]): XY => [footX + dx * out, home[1] + dy * h]) : [])];
      // 鏡頭在動時,上一格放在哪裡就先試哪裡,才不會換來換去;原位空得夠寬,或停下來了,就滑回最近的位置
      const keep = was && steering && was.slot > 0 && was.slot < spots.length && !free(home, 5) && free(spots[was.slot]);
      const slot = keep ? was.slot : spots.findIndex((at) => free(at));
      if (steering && slot > 0) this.fading = true;
      const lit = o.hit != null && hitKey(o.hit) === hoverKey, [x, y] = spots[Math.max(0, slot)], rect: Rect = [x - w / 2, y - h / 2, w, h];
      const next: Sign = { text, size: o.size, bg: o.bg, fg: o.fg, halo: o.halo, hit: o.hit, footX, foot, pole, aside: o.aside ?? false, rect, slot: Math.max(0, slot), slide: [0, 0], alpha: was?.alpha ?? 0, seen: slot < 0 ? 0 : frame };
      if (was && slot >= 0 && was.slot < spots.length) {
        const [ox, oy] = was.slot === slot ? [0, 0] : [spots[was.slot][0] - x, spots[was.slot][1] - y];
        next.slide = [(was.slide[0] + ox) * (1 - turn), (was.slide[1] + oy) * (1 - turn)];
        if (Math.abs(next.slide[0]) + Math.abs(next.slide[1]) < 0.5) next.slide = [0, 0]; else this.fading = true;
      }
      if (lit) over = next;
      if (slot < 0) return false;
      taken.push(rect); order.push(next);
      this.signs.delete(id); this.signs.set(id, next);
      return true;
    };

    const s = this.stage!, uStreet = this.u.uStreet.value, street = uStreet > 0.5, zoom = zoomOf(unit * this.geo.scale), near = street || this.landed != null || unit < 1;
    const span = this.cam.w * 1.4, facades = !near ? [] : street
      ? s.homes.filter((h) => h.town && Math.abs(h.at[0] - this.cam.x) < span && Math.abs(h.at[1] - this.cam.y) < span)
      : s.homes.filter((h) => h.plot && (!this.landed || h.block === this.landed));
    // 房子的位置與大小跟 raiseHomes 的 shader 同一套算法,牌子才插得準
    const mix = (a: number, b: number) => a + (b - a) * uStreet;
    const spots = facades.map((h) => {
      const wide = mix(h.plot ? unit * this.u.uHouse.value * this.u.uClose.value : 0, h.town ? Math.max(LOT, unit * LOT_PX) : 0);
      const [x, y, base] = this.stand(h, exag);
      return { h, foot: this.at(x, y, base), roof: this.at(x, y, base + wide * (HOUSE.h + HOUSE.roof * 0.6)), w: Math.max(12, (wide * 1.2) / unit) };
    }).filter((p) => p.foot.x > -40 && p.foot.x < W + 40 && p.foot.y > -40 && p.roof.y < H + 40);
    for (const p of spots) this.doors.push({ rect: [p.foot.x - p.w / 2, p.roof.y, p.w, p.foot.y - p.roof.y], hit: { project: p.h.project }, depth: p.foot.depth });

    // 車站與交流道的記號畫在最底下,名字等建案的牌子都放好再找空位
    const stops = !street ? [] : this.stops.filter((st) => Math.abs(st.at[0] - this.cam.x) < span && Math.abs(st.at[1] - this.cam.y) < span)
      .map((st) => ({ st, p: this.at(st.at[0], st.at[1], 0) })).filter(({ p }) => p.x > 0 && p.x < W && p.y > 0 && p.y < H);
    g.globalAlpha = smooth(0.5, 1, uStreet);
    for (const { st, p } of stops) {
      g.lineWidth = 3; g.strokeStyle = st.color; g.fillStyle = st.open ? st.color : "#fff";
      g.beginPath();
      if (st.road) { g.moveTo(p.x, p.y - 8); g.lineTo(p.x + 8, p.y); g.lineTo(p.x, p.y + 8); g.lineTo(p.x - 8, p.y); g.closePath(); } else g.arc(p.x, p.y, 6, 0, Math.PI * 2);
      g.fill(); g.stroke();
    }

    const marked = input.marked ? refKey(input.marked) : null, name = (o: { name: string; open: boolean }) => (o.open ? o.name : `${o.name}（施工中）`);
    if (near) {
      // 已經放上去的優先留著,移動時牌子才不會忽隱忽現
      const rank = (h: Home) => (h.key === marked ? 1e6 : 0) + (h.tone === "alert" ? 3e4 : 0) + (h.fresh ? 1e4 : 0) + Math.min(h.deals, 4e3) + (shown(h.key) ? 2e3 : 0);
      for (const { h, roof } of spots.map((p) => ({ ...p, r: rank(p.h) })).sort((a, b) => b.r - a.r)) {
        const on = h.key === marked, [bg, fg] = on ? [ROOF, "#fff"] : street ? TONE[h.tone] : TONE.plain;
        sign(h.key, `${h.project.name} ${street ? h.text : h.tag}`.trim(), roof.x, roof.y, { size: on ? 16 : 13, hit: { project: h.project }, bg, fg, pole: 7 });
      }
    }
    for (const { st, p } of stops) sign(`站${st.name}`, name(st), p.x, p.y + 32, { size: 13, fg: st.color, halo: "rgba(255,255,255,.92)" });
    if (this.landed || street) {
      const b = this.landed;
      if (b && !street) for (const st of b.stations) {
        const p = this.at(st.at[0], st.at[1], this.climb(b, this.tierAt(s, this.blocks.indexOf(b), st.at)) * exag + 3);
        sign(`站${st.name}`, name(st), p.x, p.y + 32, { size: 13, fg: INK, halo: "rgba(255,255,255,.9)" });
      }
      if (zoom < AREA_SIGN_ZOOM) for (const o of this.blocks) if (o !== b && o.price != null) {
        const p = this.at(o.cx, o.cy, this.climb(o, Infinity) * exag);
        sign(`島${o.key}`, `${o.label} ${Math.round(o.price)}`, p.x, p.y + 10, { size: 13, fg: "#fff", hit: { area: o.key }, halo: "rgba(8,60,92,.8)" });
      }
    } else {
      // 全台圖只有二十來個縣市,每個都要看得到:小島先選位置,擠不下就挪到旁邊。一帶裡則是成交多的先放
      const whole = this.geo.scale > 1, rank = (b: Block) => (b.far ? -1e6 : 0) + b.deals + (shown(`島${b.key}`) ? 60 : 0);
      let left = whole ? Infinity : Math.max(16, Math.round(W / 40));
      for (const b of [...this.blocks].sort(whole ? (m, n) => m.area - n.area : (m, n) => rank(n) - rank(m))) {
        const lit = hoverKey === `島${b.key}`;
        if ((b.price == null || left <= 0) && !lit) continue;
        const p = this.at(b.cx, b.cy, b.z * exag), text = `${b.label} ${b.price == null ? "成交太少" : Math.round(b.price)}`, hit = { area: b.key };
        if (sign(`島${b.key}`, text, p.x, p.y, b.far ? { size: 13, fg: "#fff", hit, halo: "rgba(8,60,92,.75)" } : { size: 13, bg: "#fff", fg: INK, hit, pole: 9, aside: whole })) left--;
      }
    }

    // 畫:剛退場的先淡出,再畫桿子,最後畫字牌
    const plate = (t: Sign, size = t.size, bg = t.bg, fg = t.fg) => {
      const [x, y, w, h] = t.rect, cx = x + w / 2 + t.slide[0], cy = y + h / 2 + t.slide[1];
      g.font = `700 ${size}px ${FONT}`;
      if (bg) { const k = size / t.size, W2 = (w - (t.bg ? 14 : 6)) * k + 14, H2 = h * k; g.fillStyle = bg; g.beginPath(); g.roundRect(cx - W2 / 2, cy - H2 / 2, W2, H2, 3); g.fill(); }
      else if (t.halo) { g.strokeStyle = t.halo; g.lineWidth = 4; g.strokeText(t.text, cx, cy + 1); }
      g.fillStyle = fg; g.fillText(t.text, cx, cy + 1);
    };
    const pole = (t: Sign, color = t.bg) => {
      if (!color || !t.pole) return;
      const [, , w, h] = t.rect, x = t.rect[0] + t.slide[0], y = t.rect[1] + t.slide[1], moved = t.slot > 0 || t.slide[0] !== 0;
      g.strokeStyle = color; g.lineWidth = 2; g.beginPath();
      g.moveTo(moved ? Math.max(x + 4, Math.min(x + w - 4, t.footX)) : x + w / 2, y < t.foot ? y + h : y); g.lineTo(t.footX, t.foot); g.stroke();
    };
    for (const [id, t] of this.signs) {
      if (t.seen === frame || (over && id === hoverKey)) continue;
      t.alpha *= 1 - turn;
      if (t.alpha < 0.04) { this.signs.delete(id); continue; }
      this.fading = true; g.globalAlpha = t.alpha; plate(t);
    }
    for (const t of order) { t.alpha += (1 - t.alpha) * turn; if (t.alpha > 0.97) t.alpha = 1; else this.fading = true; }
    for (const t of order) { g.globalAlpha = t.alpha; pole(t); }
    for (const t of [...order].reverse()) { g.globalAlpha = t.alpha; plate(t); }
    g.globalAlpha = 1;
    // 指著的那塊放大、變黃,疊在最上面;別的牌子不讓位,也就不會跑到滑鼠底下
    const lit = over as Sign | null;
    if (lit) { lit.seen = frame; lit.alpha = 1; this.signs.set(hoverKey, lit); pole(lit, SUN); plate(lit, 16, SUN, INK); }
  }

  dispose() {
    this.job?.return(undefined as never); this.spare?.job.return(undefined as never);
    for (const s of new Set([...this.built.values(), ...(this.stage ? [this.stage] : [])])) this.scrap(s);
    for (const { main, depth } of this.kit.values()) { main.dispose(); depth?.dispose(); }
    this.sea.geometry.dispose(); (this.sea.material as THREE.Material).dispose();
    this.streets?.dispose(); this.sun.shadow.map?.dispose();
    this.renderer.dispose();
  }
}
