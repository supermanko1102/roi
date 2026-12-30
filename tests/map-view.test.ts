import assert from "node:assert/strict";
import test from "node:test";
import {
  NO_FILTERS, clearFilters, countFilters, filterPoints, readStreetFilters, townHouses, withRecentPrices, writeStreetFilters, type StreetFilters,
} from "../src/lib/map-view";
import type { PresaleFC } from "../src/lib/map-types";

const householdValues = [100, 101, 150, 260, 261, 500, 501, null] as const;
const points: PresaleFC = {
  type: "FeatureCollection",
  features: householdValues.map((households, index) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [121.3 + index * 0.001, 25] },
    properties: {
      kind: "presale",
      band: "presale",
      city: "桃園市",
      district: "桃園區",
      price: 50,
      deal_count: 3,
      median_total: 1_500,
      name: households == null ? "戶數未知" : `${households}戶`,
      ...(households == null ? {} : { households }),
    },
  })),
};

const namesFor = (householdMin: number | null, householdMax: number | null) => filterPoints(points, {
  totalBand: "all",
  householdMin,
  householdMax,
  nearMetro: false,
  nearIC: false,
})!.features.map((feature) => feature.properties.name);

test("household filters accept arbitrary inclusive ranges", () => {
  assert.deepEqual(namesFor(120, 260), ["150戶", "260戶"]);
  assert.deepEqual(namesFor(null, 100), ["100戶"]);
  assert.deepEqual(namesFor(501, null), ["501戶"]);
});

test("unknown household counts remain visible only when the filter is unlimited", () => {
  assert.equal(namesFor(null, null).includes("戶數未知"), true);
  assert.equal(namesFor(null, 100).includes("戶數未知"), false);
});

test("street filters round-trip through the url and still read links shared before the redesign", () => {
  const q = new URLSearchParams();
  writeStreetFilters(NO_FILTERS, q);
  assert.equal(q.toString(), "");
  const f: StreetFilters = { totalBand: "1500", householdMin: 50, householdMax: 300, nearMetro: true, nearIC: false, activeOnly: true, rooms: "3", showCancel: true, sort: "total" };
  writeStreetFilters(f, q);
  assert.deepEqual(readStreetFilters(q), f);
  assert.equal(countFilters(f), 6);
  assert.deepEqual(clearFilters(f), { ...NO_FILTERS, sort: "total" });
  assert.deepEqual(readStreetFilters(new URLSearchParams("households_min=300&households_max=50&rooms=9&budget=x&sort=cheap&show=dev")),
    { ...NO_FILTERS, householdMin: 50, householdMax: 300 });
});

test("house signs show the same recent price as the islands, and stale projects look muted", () => {
  const base = points.features[0];
  const make = (name: string, extra: object) => ({ ...base, properties: { ...base.properties, name, ...extra } });
  const fc: PresaleFC = { type: "FeatureCollection", features: [make("甲", { recent_n: 5 }), make("乙", { cancel_count: 3, median_total: 1800 })] };
  const priced = withRecentPrices(fc, [{ city: "桃園市", district: "桃園區", name: "甲", price: 61.2, deals: 5, at: [0, 0] }])!;
  const show = (o: Partial<StreetFilters>) => townHouses(priced, { ...NO_FILTERS, ...o }).map((h) => [h.name, h.text, h.tone]);
  assert.deepEqual(show({}), [["甲", "61.2", "plain"], ["乙", "50", "soft"]]);
  assert.deepEqual(show({ rooms: "2" }), [["甲", "1,500 萬", "plain"], ["乙", "1,800 萬", "soft"]]);
  assert.deepEqual(show({ showCancel: true }), [["甲", "61.2", "plain"], ["乙", "解約 3 筆", "alert"]]);
});
