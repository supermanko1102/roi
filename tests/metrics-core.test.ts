import assert from "node:assert/strict";
import test from "node:test";
import {
  cancelRate, headlinePrice, recentPriceUsable, weightedMedian,
} from "../src/lib/metrics-core";
import { sortSummaries } from "../src/lib/map-view";
import type { ProjectSummary } from "../src/components/product-kit";

test("weighted median follows deal counts", () => {
  assert.equal(weightedMedian([{ value: 30, weight: 1 }, { value: 50, weight: 10 }]), 50);
  assert.equal(weightedMedian([]), null);
});

test("recent price sanity check", () => {
  assert.equal(recentPriceUsable(22.5, 107), false);
  assert.equal(recentPriceUsable(50, 45), true);
  assert.equal(recentPriceUsable(50, null), true);
  assert.equal(recentPriceUsable(null, 45), false);
});

test("cancel rate needs enough deals", () => {
  assert.equal(cancelRate(8, 1), null);
  assert.equal(cancelRate(95, 5), 5);
});

test("list sorting puts projects without the number last", () => {
  const base: ProjectSummary = {
    key: "", name: "", city: "桃園市", district: "中壢區", lng: 121, lat: 25, price: 40, total: 1200, area: 30,
    deals: 10, cancels: 0, stationM: null, recentN: 0, lastDeal: null,
    cancelRate: null,
  };
  const list: ProjectSummary[] = [
    { ...base, key: "a", name: "甲", price: 45, lastDeal: "2026-01-01" },
    { ...base, key: "b", name: "乙", price: null },
    { ...base, key: "c", name: "丙", price: 38, lastDeal: "2026-05-01" },
  ];
  assert.deepEqual(sortSummaries(list, "price").map((p) => p.key), ["c", "a", "b"]);
  assert.deepEqual(sortSummaries(list, "recent").map((p) => p.key), ["c", "a", "b"]);
});

test("headline price uses the last year only with enough deals", () => {
  assert.deepEqual(headlinePrice(40, { recent_n: 3, recent_price: 46 }), { recent: true, price: 46 });
  assert.deepEqual(headlinePrice(40, { recent_n: 2, recent_price: 46 }), { recent: false, price: 40 });
  assert.deepEqual(headlinePrice(null, null), { recent: false, price: null });
});

test("quarter medians drop thin quarters", async () => {
  const { quarterMedians } = await import("../src/components/drawer-kit");
  const deals = [
    ...[30, 32, 34].map((unit_price) => ({ deal_date: "2024-02-10", unit_price })),
    { deal_date: "2024-05-01", unit_price: 99 },
    ...[40, 42, 44, 46].map((unit_price) => ({ deal_date: "2024-08-20", unit_price })),
    { deal_date: null, unit_price: 50 },
  ];
  const points = quarterMedians(deals, 3);
  assert.deepEqual(points.map((p) => [p.label, p.price, p.n]), [["113年Q1", 32, 3], ["113年Q3", 43, 4]]);
});

test("交屋後首次過戶不算轉售,已有前手或超過觀察期才算", async () => {
  const { isFirstHandTransfer } = await import("../src/lib/resale");
  // 交屋後幾天、該戶第一次過戶 → 建商交屋
  assert.equal(isFirstHandTransfer("2025-03-14", "2025-03-06", false), true);
  // 同一戶先前已有買賣紀錄 → 真轉售
  assert.equal(isFirstHandTransfer("2025-05-25", "2025-03-06", true), false);
  // 交屋 10 個月後才分批過戶的第一手仍排除
  assert.equal(isFirstHandTransfer("2026-01-22", "2025-03-06", false), true);
  // 超過 30 個月的首筆紀錄(老社區、地主戶)照常算轉售
  assert.equal(isFirstHandTransfer("2027-10-01", "2025-03-06", false), false);
  assert.equal(isFirstHandTransfer(null, "2025-03-06", false), false);
});
