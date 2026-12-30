import assert from "node:assert/strict";
import test from "node:test";
import { dealFilters, dealNote, parkingText, specText, type ListDeal } from "../src/components/DealList";
import { houseArea } from "../src/lib/deal-parking";
import { unitLabel } from "../src/lib/deal-unit";

const deal = (o: Partial<ListDeal>): ListDeal => ({
  deal_date: "2026-06-02", total_price: 1612, unit_price: 50.1, area_ping: 38.1, rooms: 2, floor_no: 14, unit_id: "B棟1-14F號", addr: null,
  is_resale: false, is_store: false, parking_count: 1, parking_type: "坡道平面", parking_price: 205, parking_area_ping: 10, ...o,
});

test("a row adds up: house area x unit price + parking = total", () => {
  const d = deal({}), area = houseArea(d)!;
  assert.equal(area.toFixed(1), "28.1");
  assert.ok(Math.abs(area * d.unit_price! + d.parking_price! - d.total_price!) < 2);
  assert.equal(houseArea(deal({ area_ping: null })), null);
});

test("row text names the home, and never guesses what 0 rooms means", () => {
  assert.equal(specText(deal({})), "14 樓・2 房・28.1 坪");
  assert.equal(specText(deal({ rooms: 0, floor_no: 1 })), "1 樓・28.1 坪");
  assert.equal(specText(deal({ rooms: null, floor_no: null, area_ping: null })), "規格未登錄");
  assert.equal(unitLabel("B棟1-14F號"), "B棟1戶");
  assert.equal(unitLabel(null), "戶別未登錄");
});

test("parking is spelled out only when it is not the usual ramp-access flat space", () => {
  assert.equal(parkingText(deal({})), "含車位 205 萬");
  assert.equal(parkingText(deal({ parking_count: 2, parking_price: 400 })), "含 2 個車位 400 萬");
  assert.equal(parkingText(deal({ parking_type: "升降機械", parking_price: 0 })), "含升降機械車位，價格未拆");
  assert.equal(parkingText(deal({ parking_type: "塔式車位" })), "含塔式車位 205 萬");
  assert.equal(parkingText(deal({ parking_type: "其他" })), "含其他種類的車位 205 萬");
  const none = { parking_count: 0, parking_type: null, parking_price: 0, parking_area_ping: 0 };
  assert.equal(parkingText(deal(none)), "無車位");
  assert.equal(parkingText(deal({ ...none, parking_count: null })), "車位未登錄");
  assert.match(dealNote([deal({}), deal(none)]), /車位都是坡道平面/);
  assert.match(dealNote([deal({}), deal({ parking_type: "升降機械" })]), /沒寫種類的車位是坡道平面/);
  assert.equal(dealNote([deal(none)]), "");
});

test("filters list only the room types a project has, and vanish when there is nothing to choose", () => {
  assert.deepEqual(dealFilters([deal({}), deal({})]), []);
  const list = [deal({}), deal({ rooms: 3 }), deal({ rooms: 5 }), deal({ rooms: 0 }), deal({ rooms: 3, is_resale: true }), deal({ rooms: 2, is_store: true, is_resale: true })];
  assert.deepEqual(dealFilters(list).map((f) => [f.label, f.deals.length]), [["全部", 6], ["2 房", 1], ["3 房", 2], ["4 房以上", 1], ["其他", 2], ["轉售", 2]]);
});
