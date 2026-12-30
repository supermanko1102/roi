import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// 成交單價顯示：整數不帶小數，其餘保留一位。
export const fmtP = (v: number) => (Math.round(v * 10) / 10).toString();

// 建案明細共用的小元件
export function Fact({ label, value }: { label: string; value: string | number | null | undefined }) {
  return (
    <div className="min-w-0 border-0 border-t border-solid border-line py-2">
      <span className="block text-[13px] text-ink-soft">{label}</span>
      <b className="block text-[16px] font-bold tabular-nums wrap-anywhere">{value == null || value === "" ? "—" : value}</b>
    </div>
  );
}

/** 主要數字:小標+大字+單位 */
export function Figure({ label, value, unit, note, tone }: { label: string; value: string | null; unit: string; note?: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[14px]">{label}</p>
      <p className="mt-0.5 whitespace-nowrap leading-none tabular-nums"><b className={cn("text-[clamp(26px,2.5vw,36px)] font-black", tone)}>{value ?? "—"}</b>{value != null && <span className="ml-1 text-[14px] font-bold">{unit}</span>}</p>
      {note && <p className="mt-1 text-[13px] opacity-80">{note}</p>}
    </div>
  );
}
export const sectionTitle = "font-display text-[20px] font-black leading-tight";

export const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

// ── 價格走勢:預售期逐季中位單價,交屋後接轉售,同一條時間軸 ──────────────

type TimelineDeal = { deal_date: string | null; unit_price: number | null };
type QuarterPoint = { t: number; label: string; price: number; n: number };

/** 逐季中位單價;單季筆數不到 minN 就不畫,免得一兩筆高價戶做出假漲幅 */
export function quarterMedians(deals: TimelineDeal[], minN: number): QuarterPoint[] {
  const buckets = new Map<string, number[]>();
  for (const d of deals) {
    if (!d.deal_date || d.unit_price == null || +d.unit_price <= 0) continue;
    const [y, m] = d.deal_date.split("-").map(Number);
    if (!y || !m) continue;
    const key = `${y}-${Math.floor((m - 1) / 3)}`;
    (buckets.get(key) ?? buckets.set(key, []).get(key)!).push(+d.unit_price);
  }
  return [...buckets.entries()]
    .filter(([, prices]) => prices.length >= minN)
    .map(([key, prices]) => {
      const [y, q] = key.split("-").map(Number);
      return { t: y + (q + 0.5) / 4, label: `${y - 1911}年Q${q + 1}`, price: median(prices)!, n: prices.length };
    })
    .sort((a, b) => a.t - b.t);
}

const yearFraction = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return y + ((m - 1) + ((d || 15) - 1) / 31) / 12;
};


export function PriceTimeline({ deals, resales, handover, wide }: {
  deals: TimelineDeal[]; resales: TimelineDeal[]; handover: string | null; wide?: boolean;
}) {
  const TL = { w: wide ? 620 : 340, h: wide ? 190 : 132, l: 30, r: 12, t: 12, b: 22 };
  const pre = quarterMedians(deals, 3);
  const post = quarterMedians(resales, 3);
  const all = [...pre, ...post];
  if (pre.length < 3 && (pre.length < 1 || post.length < 1)) return null;

  const hx = handover && post.length ? yearFraction(handover) : null;
  const t0 = Math.min(...all.map((p) => p.t)), t1 = Math.max(...all.map((p) => p.t), t0 + 0.5);
  const lo = Math.min(...all.map((p) => p.price)), hi = Math.max(...all.map((p) => p.price));
  const pad = Math.max((hi - lo) * 0.15, hi * 0.03);
  const yMin = lo - pad, yMax = hi + pad;
  const x = (t: number) => TL.l + ((t - t0) / (t1 - t0)) * (TL.w - TL.l - TL.r);
  const y = (v: number) => TL.t + (1 - (v - yMin) / (yMax - yMin)) * (TL.h - TL.t - TL.b);
  const line = (pts: QuarterPoint[]) => pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.price).toFixed(1)}`).join(" ");
  const years: number[] = [];
  for (let yr = Math.ceil(t0); yr <= Math.floor(t1); yr++) years.push(yr);
  const yearStep = Math.max(1, Math.ceil(years.length / 5));

  const first = pre[0], last = pre[pre.length - 1];
  const change = pre.length >= 2 ? (last.price / first.price - 1) * 100 : null;
  const dir = change == null ? null : Math.abs(change) < 2 ? "幾乎沒變" : change > 0 ? "漲" : "跌";

  return (
    <section aria-label="價格走勢">
      <h2 className={sectionTitle}>價格怎麼走</h2>
      {change != null && (
        <p className="mt-1.5 text-[15px] leading-[1.6] text-ink-soft">
          預售期間一坪從 <b className="num text-ink">{fmtP(first.price)}</b> 萬（{first.label}）
          {dir === "幾乎沒變" ? "到" : dir === "漲" ? "漲到" : "跌到"} <b className="num text-ink">{fmtP(last.price)}</b> 萬（{last.label}）
          {dir !== "幾乎沒變" && <>，{dir}了 <b className="num text-ink">{Math.abs(change).toFixed(0)}%</b></>}。
          {post.length > 0 && <> 交屋後轉售最近一季一坪約 <b className="num text-ink">{fmtP(post[post.length - 1].price)}</b> 萬。</>}
        </p>
      )}
      <div className="mt-2">
        <svg viewBox={`0 0 ${TL.w} ${TL.h}`} className="block w-full" role="img"
          aria-label={`逐季成交單價:預售 ${pre.length} 季${post.length ? `、轉售 ${post.length} 季` : ""}`}>
          {[yMin + pad, yMax - pad].map((v, i) => (
            <g key={i}>
              <line x1={TL.l} x2={TL.w - TL.r} y1={y(v)} y2={y(v)} stroke="#e0e8ed" strokeWidth="1" />
              <text x={TL.l - 5} y={y(v) + 3} textAnchor="end" fontSize="8.5" fill="#51626e">{fmtP(v)}</text>
            </g>
          ))}
          {years.filter((_, i) => i % yearStep === 0).map((yr) => (
            <text key={yr} x={x(yr)} y={TL.h - 7} textAnchor="middle" fontSize="8.5" fill="#51626e">{yr - 1911}年</text>
          ))}
          {hx != null && hx > t0 && hx < t1 && (
            <g>
              <line x1={x(hx)} x2={x(hx)} y1={TL.t} y2={TL.h - TL.b} stroke="#a76f1d" strokeWidth="1" strokeDasharray="3 3" />
              <text x={x(hx) + 3} y={TL.t + 7} fontSize="8.5" fontWeight="700" fill="#a76f1d">交屋</text>
            </g>
          )}
          {pre.length > 1 && <path d={line(pre)} fill="none" stroke="#0f6391" strokeWidth="1.8" strokeLinejoin="round" />}
          {post.length > 1 && <path d={line(post)} fill="none" stroke="#a76f1d" strokeWidth="1.8" strokeLinejoin="round" />}
          {pre.map((p) => (
            <circle key={`a${p.t}`} cx={x(p.t)} cy={y(p.price)} r="2.6" fill="#0f6391">
              <title>{`${p.label} 預售 ${fmtP(p.price)} 萬/坪(${p.n} 筆)`}</title>
            </circle>
          ))}
          {post.map((p) => (
            <circle key={`b${p.t}`} cx={x(p.t)} cy={y(p.price)} r="2.6" fill="#fff" stroke="#a76f1d" strokeWidth="1.8">
              <title>{`${p.label} 轉售 ${fmtP(p.price)} 萬/坪(${p.n} 筆)`}</title>
            </circle>
          ))}
        </svg>
        <div className="flex flex-wrap items-center gap-x-3 px-1 text-[12px] text-ink-soft">
          <span><i className="mr-1 inline-block size-[7px] rounded-full bg-sea align-middle" />預售成交</span>
          {post.length > 0 && <span><i className="mr-1 inline-block size-[7px] rounded-full border-[1.5px] border-amber bg-white align-middle" />交屋後轉售</span>}
          <span className="ml-auto">每點＝一季中位單價（萬／坪）</span>
        </div>
      </div>
      <p className="mt-1.5 text-[12px] leading-normal text-ink-soft">
        單季不到 3 筆的季別不畫。前後期賣的樓層與坪數可能不同，漲跌不等於同一戶的增值。
      </p>
    </section>
  );
}

const MATCH_LABEL: Record<string, string> = {
  parcel: "地號比對", "leju-door": "建案門牌查證", "presale-door": "預售登錄的門牌", "permit-door": "使用執照門牌清單",
  neighbor: "鄰棟推定",
};

/** 資料可信度:位置是否確認、轉售是怎麼對到這個案的 */
export function DataConfidence({ located, matching, firstHandExcluded = 0 }: {
  located: boolean; matching: { method: string | null; doors: number; min_confidence: number }[];
  firstHandExcluded?: number;
}) {
  const doors = matching.reduce((sum, m) => sum + m.doors, 0);
  const weakest = matching.length ? Math.min(...matching.map((m) => m.min_confidence)) : 100;
  if (located && doors === 0) return null;
  return (
    <section aria-label="資料可信度">
      <h2 className={sectionTitle}>這些資料有多可靠</h2>
      <ul className="mt-2 list-none p-0 text-[14px] leading-[1.65] text-ink-soft">
        {!located && (
          <li className="border-0 border-t border-solid border-line py-2.5 text-[#785415]">
            <b>位置還沒確認。</b>登錄的地址只寫到路段或地號，找不到確切門牌，所以這個案不在地圖上；成交紀錄不受影響。
          </li>
        )}
        {doors > 0 && (
          <li className="border-0 border-t border-solid border-line py-2.5">
            <b className="text-ink">轉售是用門牌對回本案的</b>，共 <b className="num text-ink">{doors}</b> 個門牌（
            {matching.map((m) => `${MATCH_LABEL[m.method ?? "parcel"] ?? m.method} ${m.doors}`).join("、")}）。
            {weakest < 100
              ? ` 其中部分是依鄰近位置與完工年推定，把握度約 ${weakest}/100，可能混入隔壁棟。`
              : " 都是官方登錄可直接對應的門牌。"}
          </li>
        )}
        {firstHandExcluded > 0 && (
          <li className="border-0 border-t border-solid border-line py-2.5">
            <b className="text-ink">轉售只算真的轉手。</b>另有 <b className="num text-ink">{firstHandExcluded}</b> 筆是交屋時建商過戶給原買方的紀錄，
            價格是幾年前簽約時談的，不是現在的行情，所以沒有算進轉售。
          </li>
        )}
      </ul>
    </section>
  );
}
