import test from "node:test";
import assert from "node:assert/strict";
import { splitHousehold } from "../src/lib/household-names";
import { parseStack } from "../src/lib/deal-unit";
import { spreadOut } from "../etl/site/spread";

test("names that carry a household number go back to one project", () => {
  const cases: [string, string, string, string, string][] = [
    ["桃園市", "中壢區", "合硯-光合硯A3-04", "合硯-光合硯", "A3-04F"],
    ["桃園市", "中壢區", "合硯-光合硯S2-01", "合硯-光合硯", "S2-01F"],
    ["桃園市", "楊梅區", "櫻花博D1-08", "櫻花博", "D1-08F"],
    ["桃園市", "楊梅區", "櫻花博01-S3", "櫻花博", "01-S3"],
    ["新北市", "汐止區", "合嘉-耀東城C5-9F", "合嘉-耀東城", "C5-9F"],
    ["新北市", "汐止區", "合康-御東城A5-9", "合康-御東城", "A5-9F"],
    ["基隆市", "仁愛區", "仁愛富悅-A區 (A1-2F)", "仁愛富悅", "A區A1-2F"],
    ["基隆市", "仁愛區", "仁愛富悅-B區(A1-6F)", "仁愛富悅", "B區A1-6F"],
  ];
  for (const [city, district, name, project, unit] of cases) assert.deepEqual(splitHousehold(city, district, name), { project, unit });
  assert.equal(parseStack("A3-04F")?.stack, "A3", "the building chart groups floors of the same stack");
});

test("merged names, real phases and same names elsewhere are left alone", () => {
  for (const [city, district, name] of [
    ["桃園市", "中壢區", "合硯-光合硯"], ["新北市", "汐止區", "合嘉-耀東城"], ["嘉義市", "嘉義市", "松町5"], ["新北市", "三重區", "市政官邸1號"],
    ["桃園市", "楊梅區", "櫻花博二期"], ["桃園市", "桃園區", "櫻花博A1-03"], ["新竹縣", "竹北市", "合硯學馥"],
  ]) assert.equal(splitHousehold(city, district, name), null, name);
});

test("projects registered at one spot stay next to it, apart from each other", () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ lat: 24.97, lng: 121.22, name: `${i}` })), alone = { lat: 25, lng: 121, name: "獨自一個" };
  const moved = spreadOut([...many, alone], (p) => p.name);
  assert.equal(moved.get(alone), undefined);
  const metres = ([lng, lat]: [number, number]) => [(lng - 121.22) * 111_320 * Math.cos((24.97 * Math.PI) / 180), (lat - 24.97) * 111_320];
  const at = many.map((p) => metres(moved.get(p)!));
  assert.ok(Math.max(...at.map(([x, y]) => Math.hypot(x, y))) < 350, "a hundred of them stay within a few blocks");
  let near = Infinity;
  at.forEach((a, i) => at.slice(i + 1).forEach((b) => { near = Math.min(near, Math.hypot(a[0] - b[0], a[1] - b[1])); }));
  assert.ok(near > 40, `houses do not overlap (${near.toFixed(0)} m apart)`);
});
