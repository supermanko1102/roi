import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CITIES, MAPS, TAIWAN, type AnyMap } from "../src/lib/cities";
import { inRing } from "../src/lib/geo";
import { INITIAL_STATE, areaPrice, readIslandState, writeIslandState } from "../src/lib/island-core";
import { buildBlocks, farBlocks, targetHeight, type Camera } from "../src/lib/island-blocks";
import { Flight } from "../src/lib/island-flight";
import { terrace, tiersFor } from "../src/lib/island-terrain";
import * as THREE from "three";
import { covers, groundMatrix, plan, touches, type Shot } from "../src/lib/street-ground";
import { AREA_SIGN_ZOOM, MAX_ZOOM, OVERHEAD, PROJECT_ZOOM, STREET_SLACK, STREET_ZOOM } from "../src/lib/map-const";
import { streetStyle } from "../src/lib/street-style";
import { carveIslands, signedArea, simplifyRing, toLngLat, toXY, unitAt, zoomOf, type IslandGeo, type XY } from "../src/lib/island-geo";

test("area price is weighted by deals and refuses thin samples", () => {
  assert.deepEqual(areaPrice([{ price: 50, deals: 9 }]), { price: null, deals: 9 });
  assert.deepEqual(areaPrice([{ price: 40, deals: 30 }, { price: 80, deals: 5 }]), { price: 40, deals: 35 });
});

const box = (x: number, y: number, w: number, h: number): XY[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

test("touching, overlapping and enclosed areas all become separate islands", () => {
  const areas = [[box(0, 0, 200, 200)], [box(200, 0, 200, 200)], [box(20, 20, 160, 160)], [box(270, 80, 40, 40)], [box(600, 0, 4, 90)]];
  const islands = carveIslands(areas, { cell: 4, strait: 9, minRadius: 26 });
  assert.equal(islands.length, areas.length);
  islands.forEach((a, i) => {
    assert.ok(a.length > 0 && a.every((r) => signedArea(r) > 0), `area ${i} has land`);
    islands.forEach((b, j) => {
      if (i !== j) for (const p of a.flat()) assert.ok(!b.some((r) => inRing(p[0], p[1], r)), `${i} overlaps ${j}`);
    });
  });
});

test("home url state round-trips, ignores bad or retired input and stays empty by default", () => {
  assert.equal(writeIslandState(INITIAL_STATE), "");
  assert.deepEqual(readIslandState(new URLSearchParams("b=2200&p=25&lv=x&h=area")), INITIAL_STATE);   // 以前分享出去、帶著預算的網址
  assert.equal(readIslandState(new URLSearchParams("at=桃園市|八德")).level, "zone");   // 改預設之前的網址
  for (const level of ["zone", "district"] as const) for (const area of [null, "桃園市|八德區"]) {
    const t = { ...INITIAL_STATE, level, area };
    assert.deepEqual(readIslandState(new URLSearchParams(writeIslandState(t))), t);
  }
});

test("projection round-trips and rings keep a counter-clockwise outline", () => {
  const [lng, lat] = toLngLat(...toXY(121.25, 24.94));
  assert.ok(Math.abs(lng - 121.25) < 1e-9 && Math.abs(lat - 24.94) < 1e-9);
  const cw: XY[] = [[0, 0], [0, 100], [50, 101], [100, 100], [100, 0], [0, 0]];
  const ring = simplifyRing(cw, 5);
  assert.ok(signedArea(ring) > 0);
  assert.equal(ring.length, 4);
});

const terrain = (map: AnyMap) => JSON.parse(fs.readFileSync(path.join(__dirname, `../public/geo/${map}.json`), "utf-8")) as IslandGeo;

test("every county is an island on the nationwide map", () => {
  const geo = terrain(TAIWAN);
  assert.deepEqual(geo.districts.map((d) => d.key).sort(), CITIES.map((c) => c.name).sort());
  assert.ok(geo.scale > 1 && !geo.zones.length);
});

for (const { key: map } of [...MAPS, { key: TAIWAN }] as { key: AnyMap }[]) test(`terrain of ${map} has a separate usable island for every area`, () => {
  const geo = terrain(map), cities = CITIES.filter((c) => c.map === map).map((c) => c.name);
  if (map !== TAIWAN) assert.deepEqual([...new Set(geo.districts.map((d) => d.city))].sort(), cities.sort());
  for (const group of [geo.zones, geo.districts]) {
    assert.equal(new Set(group.map((z) => z.key)).size, group.length);
    // 每個生活圈、每個行政區都要是自己獨立的一座島
    const boxes = group.map((s) => { const p = s.rings.flat(), xs = p.map((q) => q[0]), ys = p.map((q) => q[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; });
    group.forEach((a, i) => {
      for (const r of a.rings) assert.ok(r.length >= 3 && signedArea(r) > 0, a.key);
      group.forEach((b, j) => {
        if (i === j || boxes[i][0] > boxes[j][2] || boxes[i][2] < boxes[j][0] || boxes[i][1] > boxes[j][3] || boxes[i][3] < boxes[j][1]) return;
        for (const p of a.rings.flat()) assert.ok(!b.rings.some((r) => inRing(p[0], p[1], r)), `${a.key} overlaps ${b.key}`);
      });
    });
  }
  // 軌道與車站都在自己的陸地範圍裡
  const [x0, y0, x1, y1] = geo.box;
  for (const [x, y] of [...geo.rails.flat(), ...geo.stations.map((s) => s.at)]) assert.ok(x >= x0 - 60 && x <= x1 + 60 && y >= y0 - 60 && y <= y1 + 60);
});

test("projects without an exact position count and are listed, but get no house", () => {
  const geo = terrain("north"), d = geo.districts[0], [x, y] = d.rings[0].reduce((q, p) => [q[0] + p[0] / d.rings[0].length, q[1] + p[1] / d.rings[0].length], [0, 0]);
  const one = (name: string, at: XY | null) => ({ name, city: d.city, district: d.name, price: 50, deals: 9, at });
  const data = { as_of: null, projects: [one("甲", null), one("乙", [x, y]), one("丙", null)], zones: [], districts: [{ key: d.key, price: 50, deals: 27, projects: [0, 1, 2] }] };
  const block = buildBlocks(geo, data, "district").find((b) => b.key === d.key)!;
  assert.deepEqual(block.projects.map((p) => p.name), ["甲", "乙", "丙"]);
  assert.deepEqual(block.plots.map((p) => p != null), [false, true, false]);
});

test("zoom levels match ordinary web maps", () => {
  assert.ok(Math.abs(zoomOf(unitAt(15.3)) - 15.3) < 1e-9);
  // 北緯 25 度、512px 圖磚、第 16 級:每 px 約 1.08 公尺(1 單位=10 公尺)
  assert.ok(Math.abs(unitAt(16) * 10 - 1.08) < 0.01);
});

test("street picture is pinned to the ground it was drawn from", () => {
  // 轉了 90 度的一張:右緣朝北、上緣朝西
  const m = groundMatrix([100, 50], [100, 80], [60, 50]);
  const uv = (x: number, y: number) => { const v = new THREE.Vector3(x, y, 1).applyMatrix3(m); return [+v.x.toFixed(6), +v.y.toFixed(6)]; };
  assert.deepEqual(uv(100, 50), [0.5, 0.5]);
  assert.deepEqual(uv(100, 80), [1, 0.5]);
  assert.deepEqual(uv(60, 50), [0.5, 1]);
});

test("streets are redrawn only when the view leaves the picture or changes scale", () => {
  const want: Shot = { x: 0, y: 0, unit: 0.1, turn: 0, w: 1000, h: 800 }, have = plan(want);
  assert.ok(have.w > want.w && have.h > want.h, "drawn with spare room");
  assert.ok(covers(have, want, true));
  assert.ok(covers(have, { ...want, x: 5 }, true), "a small pan stays inside");
  assert.ok(!covers(have, { ...want, x: 40 }, false), "a long pan does not");
  assert.ok(covers(have, { ...want, unit: 0.09 }, false) && !covers(have, { ...want, unit: 0.09 }, true), "slight zoom is redrawn once at rest");
  assert.ok(!covers(have, { ...want, turn: 1 }, false));
  // 超大螢幕:畫布有上限,而且畫完就算數,不會一直重畫
  const huge = { ...want, w: 5000, h: 2600 };
  assert.ok(plan(huge).w <= 3072 && covers(plan(huge), huge, true));
});

test("streets are swapped in place when zooming into the same spot, and faded in elsewhere", () => {
  const old: Shot = { x: 0, y: 0, unit: 1, turn: 0, w: 1000, h: 800 };
  assert.ok(touches(old, { ...old, unit: 0.1 }), "zooming in keeps the blurry one until the sharp one is ready");
  assert.ok(!touches(old, { ...old, unit: 10 }), "zooming far out starts over");
  assert.ok(!touches(old, { ...old, x: 5000 }), "somewhere else starts over");
});

test("the way back to the islands is a little further out than the way in, and names outlast the switch", () => {
  assert.ok(STREET_SLACK > 0 && STREET_SLACK < 0.5);
  assert.ok(STREET_ZOOM < OVERHEAD[0] && STREET_ZOOM < AREA_SIGN_ZOOM && AREA_SIGN_ZOOM < MAX_ZOOM);
  assert.ok(STREET_ZOOM + 0.2 < PROJECT_ZOOM, "flying to a project always lands on the streets");
});

test("street style keeps the tile source, puts rails under road names and drops foreign-language labels", () => {
  const style = streetStyle({
    sources: { openmaptiles: { type: "vector", url: "x" } },
    layers: [
      { id: "background", type: "background", paint: {} }, { id: "boundary_2", type: "line" }, { id: "highway_minor", type: "line", paint: {} },
      { id: "highway-name-minor", type: "symbol", layout: { "text-field": ["get", "name:latin"] }, paint: {} }, { id: "highway-shield-non-us", type: "symbol" },
    ],
  });
  assert.deepEqual(style.layers.map((l: any) => l.id), ["background", "highway_minor", "rail-open", "rail-building", "highway-name-minor"]);
  assert.equal(style.sources.openmaptiles.url, "x");
  assert.deepEqual(style.layers.at(-1).layout["text-field"][1], ["get", "name:zh-Hant"]);
});

test("terrain height speaks price: one more terrace per 20 萬, same ruler for every island", () => {
  const geo = terrain("north");
  assert.deepEqual([null, 12, 20, 28, 50, 194].map(tiersFor), [1, 1, 1, 2, 3, 10]);
  const at = (price: number | null, landed: string | null = null) => targetHeight({ key: "a", price }, landed);
  assert.ok(Math.abs(at(100) / at(50) - 2) < 1e-9 && at(28) > at(null));
  assert.ok(at(100, "b") < at(100) && at(100, "b") > at(null) && at(null, "b") === at(null));   // 登上別座島時退低,但不沉下去
  assert.equal(at(100, "a"), at(100));
  for (const s of [...geo.districts, ...geo.zones.filter((_, i) => i % 6 === 0)]) for (const ring of s.rings) {
    const t = terrace(ring, 194);
    assert.equal(Math.max(...t.terraces.map((x) => x.tier)), 10, s.key);        // 再小的島,階數也要數得出來
    assert.equal(t.terraces.filter((x) => x.tier === 1).length, 1);
    assert.equal(t.tierAt([ring[0][0], ring[0][1]]), 1);
    const top = t.terraces.find((x) => x.tier === 10)!.outer, mid = top.reduce((q, p) => [q[0] + p[0] / top.length, q[1] + p[1] / top.length], [0, 0]) as XY;
    if (inRing(mid[0], mid[1], top)) assert.ok(t.tierAt(mid) >= 9, s.key);
  }
});

test("other counties surround a region as backdrop, at the same scale and never twice", () => {
  const taiwan = terrain(TAIWAN), data = { as_of: null, projects: [], zones: [], districts: taiwan.districts.map((d) => ({ key: d.key, price: 30, deals: 20, projects: [] })) };
  for (const { key: map } of MAPS) {
    const far = farBlocks(taiwan, data, map), own = CITIES.filter((c) => c.map === map).map((c) => c.name);
    assert.ok(far.every((b) => b.far && !own.includes(b.city) && !b.projects.length), map);
    if (map === "kinmen") assert.equal(far.length, 0);   // 金門在全台圖上畫得比實際近,不能拿來當遠景
    else assert.equal(far.length, CITIES.filter((c) => c.map !== map && c.map !== "kinmen").length, map);
  }
  // 桃園從南邊看過去,要落在它真正的位置上
  const seen = farBlocks(taiwan, data, "kaoping").find((b) => b.city === "桃園市")!, real = terrain("north").districts.filter((d) => d.city === "桃園市").flatMap((d) => d.rings.flat());
  const middle = (n: 0 | 1) => (Math.min(...real.map((p) => p[n])) + Math.max(...real.map((p) => p[n]))) / 2;
  assert.ok(Math.hypot(seen.cx - middle(0), seen.cy - middle(1)) < 1500);
});

const flights: [string, Camera, Camera][] = [
  ["dive into a far street", { x: 0, y: 0, w: 4000 }, { x: 900, y: -400, w: 60 }],
  ["climb back out", { x: 900, y: -400, w: 60 }, { x: 0, y: 0, w: 4000 }],
  ["hop to a neighbour", { x: 0, y: 0, w: 700 }, { x: 900, y: 0, w: 800 }],
  ["zoom on the spot", { x: 5, y: 5, w: 4000 }, { x: 5, y: 5, w: 500 }],
];
const near = (a: number, b: number, tolerance = 1e-6) => Math.abs(a - b) <= tolerance;

test("a flight starts and lands gently, exactly on its target, without throwing it off screen", () => {
  for (const [name, from, to] of flights) {
    const f = new Flight(from, to), off = (c: Camera) => Math.hypot(to.x - c.x, to.y - c.y) / c.w, frames = [from];
    while (f.done < 1) frames.push(f.step(8));
    const last = frames.at(-1)!, step = (i: number) => Math.abs(Math.log(frames[i + 1].w / frames[i].w)) + Math.hypot(frames[i + 1].x - frames[i].x, frames[i + 1].y - frames[i].y) / frames[i].w;
    assert.ok(near(last.x, to.x) && near(last.y, to.y) && near(last.w, to.w), name);
    assert.ok(f.ms <= 1700, name);
    const fastest = Math.max(...frames.slice(1).map((_, i) => step(i)));
    assert.ok(step(0) < fastest * 0.2 && step(frames.length - 2) < fastest * 0.2, `${name} eases both ends`);
    // 目的地在畫面上只會越來越靠近中央
    for (let i = 1; i < frames.length; i++) assert.ok(off(frames[i]) <= off(frames[i - 1]) + 1e-6, `${name} drifts at ${i}`);
  }
});

test("changing course mid-flight keeps moving, and a new map scale does not move the picture", () => {
  const [, from, to] = flights[0], first = new Flight(from, to);
  const moved = (a: Camera, b: Camera) => Math.hypot(Math.log(b.w / a.w), Math.hypot(b.x - a.x, b.y - a.y) / a.w);
  let here = from;
  while (first.done < 0.4) here = first.step(8);
  const second = new Flight(here, { x: 700, y: 300, w: 50 }, first), pace = moved(here, first.step(8));
  assert.ok(moved(here, second.step(8)) > pace * 0.5, "does not stop first");
  const other = first.moved(8, 100, -50), a = first.step(40), b = other.step(40);
  assert.ok(near(b.x, a.x * 8 + 100, 1e-3) && near(b.y, a.y * 8 - 50, 1e-3) && near(b.w, a.w * 8, 1e-3));
});
