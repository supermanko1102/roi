import test from "node:test";
import assert from "node:assert/strict";
import { normAddrKey } from "../etl/addr";
import { normalizeCnNums, onePlace, parseSiteAddress, siteAddressCandidates, splitVillage, toHalf } from "../etl/geocode-project-address";
import { extractDoor } from "../etl/match-presale-doors";
import { cityByName, stripArea } from "../src/lib/cities";
import { parseLandLot } from "../etl/geocode-landlots";

test("parseSiteAddress only classifies exact door, crossroad, or road", () => {
  assert.deepEqual(parseSiteAddress("桃園市", "中壢區", "民權路四段557巷13號旁"), {
    kind: "door", road: "民權路四段557巷", q: "桃園市中壢區民權路四段557巷13號",
  });
  assert.deepEqual(parseSiteAddress("桃園市", "中壢區", "月山路與青山一路交叉口旁"), {
    kind: "cross", road: "月山路", road2: "青山一路",
    q: "桃園市中壢區月山路", q2: "桃園市中壢區青山一路",
  });
  assert.equal(parseSiteAddress("桃園市", "大園區", "科一街上")?.kind, "road");
});

test("normalizeCnNums makes NLSC street names comparable to LVR addresses", () => {
  assert.equal(normalizeCnNums(toHalf("員本里１９鄰新富十一街１５９號")), "員本里19鄰新富11街159號");
  assert.equal(normalizeCnNums("中山路一段928巷"), "中山路1段928巷");
  assert.equal(normalizeCnNums("二十一街"), "21街");
  assert.equal(normalizeCnNums("十全街"), "10全街");
  // 誤轉不影響相等性:兩側都過同一個轉換
  assert.equal(normalizeCnNums("統一路"), "統1路");
  // 非合法數字組合維持原樣
  assert.equal(normalizeCnNums("一九路"), "一九路");
});

test("parseLandLot extracts section and first 8-digit parcel number", () => {
  assert.deepEqual(parseLandLot("三民段28地號等"), { sect: "三民段", no8: "00280000" });
  assert.deepEqual(parseLandLot("斯馨段50、56地號"), { sect: "斯馨段", no8: "00500000" });
  assert.deepEqual(parseLandLot("中路二段29-1地號"), { sect: "中路二段", no8: "00290001" });
  assert.deepEqual(parseLandLot("桃園段武陵小段123地號"), { sect: "桃園段武陵小段", no8: "01230000" });
  assert.equal(parseLandLot("國際路二段"), null);
});

test("community streets are ordered after deal address and deduplicated", () => {
  assert.deepEqual(siteAddressCandidates(" 中正路1號 ", ["中正路1號", "民權路2號", "", "民權路2號"]), [
    { raw: "中正路1號", source: "deal" },
    { raw: "民權路2號", source: "community" },
  ]);
  assert.deepEqual(siteAddressCandidates(null, ["民權路2號"]), [
    { raw: "民權路2號", source: "community" },
  ]);
});

test("permitQueryTail extracts fuzzy query key after 字第", async () => {
  const { permitQueryTail } = await import("../etl/match-permit-doors");
  assert.equal(permitQueryTail("109桃市都建執照字第會龍01641號"), "會龍01641");
  assert.equal(permitQueryTail("(109)桃市都建執照字第會龍01641號"), "會龍01641");
  assert.equal(permitQueryTail("105桃市都建執照字第會龍01168-2"), "會龍01168");
  assert.equal(permitQueryTail("１０９桃市都建執字第會楊００５０８-２"), "會楊00508");
  assert.equal(permitQueryTail("亂七八糟"), null);
});

test("permitMatchKey normalizes year, zeros, parens and revision suffix", async () => {
  const { permitMatchKey, cnRocDate } = await import("../etl/match-permit-doors");
  assert.equal(permitMatchKey("(109)桃市都建執照字第會龍01641號"),
    permitMatchKey("109桃市都建執照字第會龍01641-2"));
  assert.equal(permitMatchKey("109桃市都建執照字第會龍01641號"), "109|會龍1641");
  assert.notEqual(permitMatchKey("108桃市都建執照字第會龍01641號"),
    permitMatchKey("109桃市都建執照字第會龍01641號"));
  assert.equal(cnRocDate("113年04月10日"), "2024-04-10");
  assert.equal(cnRocDate("113年13月10日"), null);
  assert.equal(cnRocDate("年月日"), null);
});

test("parsePermit handles mangled permit formats and permitsMatch guards collisions", async () => {
  const { parsePermit, permitQueryTail, permitsMatch } = await import("../etl/match-permit-doors");
  assert.deepEqual(parsePermit("108桃市都建執照01465-1號"),
    { year: 108, prefix: "", serial: "1465", serialRaw: "01465" });
  assert.deepEqual(parsePermit("桃市都建執照字會觀01532-01號"),
    { year: null, prefix: "會觀", serial: "1532", serialRaw: "01532" });
  assert.equal(permitQueryTail("108桃市都建執照01465-1號"), "01465");
  const a = parsePermit("(109)桃市都建執照字第會龍01641號");
  assert.equal(permitsMatch(a, parsePermit("109桃市都建執字第會龍01641-2")), "exact");
  assert.equal(permitsMatch(a, parsePermit("108桃市都建執照字第會龍01641號")), null);
  assert.equal(permitsMatch(a, parsePermit("109桃市都建執照字第會楊01641號")), null);
  assert.equal(permitsMatch(parsePermit("108桃市都建執照01465號"),
    parsePermit("(108)桃市都建執照字第會桃01465號")), "lenient");
});

test("cnRocDate rejects rolled-over calendar dates", async () => {
  const { cnRocDate } = await import("../etl/match-permit-doors");
  assert.equal(cnRocDate("92年02月29日"), null);
  assert.equal(cnRocDate("113年02月29日"), "2024-02-29");
});

test("townships, county-level cities and cities without districts share the same address rules", () => {
  assert.equal(parseSiteAddress("宜蘭縣", "頭城鎮", "宜蘭縣頭城鎮沙成路2巷69號旁")?.q, "宜蘭縣頭城鎮沙成路2巷69號");
  assert.equal(parseSiteAddress("苗栗縣", "苑裡鎮", "苗栗縣苑裡鎮苑坑里6鄰苑坑60號旁")?.q, "苗栗縣苑裡鎮苑坑60號");
  assert.equal(parseSiteAddress("新竹市", "新竹市", "新竹市新竹市埔頂路100號")?.q, "新竹市埔頂路100號");
  assert.equal(parseSiteAddress("嘉義市", "嘉義市", "嘉義市嘉義市健康五街與湖美三路口")?.kind, "cross");
  assert.equal(parseSiteAddress("嘉義縣", "新港鄉", "嘉義縣新港鄉中洋村"), null);
  assert.equal(stripArea("台中市東區十甲北二街", "東區"), "十甲北二街");
  assert.deepEqual(splitVillage("後潭里後潭４２４號"), { village: "後潭里", rest: "後潭４２４號" });
  assert.deepEqual(splitVillage("八里大道1號"), { village: "", rest: "八里大道1號" });
  assert.deepEqual(splitVillage("新村二街5號"), { village: "", rest: "新村二街5號" });
});

test("address keys are identical however the city name is repeated", () => {
  const hsinchu = cityByName("新竹市")!, yilan = cityByName("宜蘭縣")!;
  assert.equal(normAddrKey(hsinchu, "新竹市", "新竹市新竹市埔頂路１００號三樓"), "新竹市埔頂路１００號");
  assert.equal(normAddrKey(hsinchu, "新竹市", "埔頂路１００號"), "新竹市埔頂路１００號");
  assert.equal(normAddrKey(yilan, "礁溪鄉", "宜蘭縣礁溪鄉德陽路２４２巷５號二樓"), "宜蘭縣礁溪鄉德陽路２４２巷５號");
  assert.equal(normAddrKey(yilan, "礁溪鄉", "德陽路２４２巷５號"), "宜蘭縣礁溪鄉德陽路２４２巷５號");
  assert.equal(extractDoor(hsinchu, "新竹市", "新竹市新竹市埔頂路100號")?.addrKey, "新竹市埔頂路１００號");
  const taoyuan = cityByName("桃園市")!;
  assert.equal(extractDoor(taoyuan, "觀音區", "桃園市觀音區新村路二段73號三樓之1")?.street, "新村路二段", "路名裡的「村」不是村名");
  assert.equal(extractDoor(taoyuan, "中壢區", "桃園市中壢區中成里11鄰吉安街5號")?.street, "吉安街");
});

test("same-named lanes far apart in one township are not guessed", () => {
  const a = { lat: 23.9266, lng: 120.3176 }, near = { lat: 23.9268, lng: 120.3177 }, far = { lat: 23.96, lng: 120.33 };
  assert.equal(onePlace([a, near]), a);
  assert.equal(onePlace([a, far]), null);
  assert.equal(onePlace([]), null);
});
