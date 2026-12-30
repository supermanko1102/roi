// 一個建案現在算預售、新成屋還是中古屋(純運算,不碰 DB/React)。
// 每日匯出時照日期重算,放著跑也會自己從預售變成新成屋、再變成中古屋。
//  1. 有可信的完工日 → 未滿 2 年是新成屋,滿 2 年是中古屋
//  2. 沒有完工日,近兩年有預售成交 → 預售中
//  3. 沒有完工日,也超過兩年沒有預售成交 → 不猜,只說預售已結束
//     (查得到完工日的案,89% 在最後一筆預售後兩年內就完工了)

export type Stage = "presale" | "new" | "used" | "ended";
export type ProjectStage = {
  stage: Stage;
  completed: string | null;      // 採用的完工日
  year_only: boolean;            // 只知道哪一年完工(由成交紀錄反推),日期不可當真
  age: number | null;            // 完工滿幾年
  last_presale: string | null;   // 最後一筆預售成交日
};
export type Completion = { date: string; yearOnly: boolean };

const NEW_YEARS = 2;
const SELLING_YEARS = 2;
/** 完工超過這麼久還有過半的預售成交,代表完工日配到別棟(多半是同名或同址的舊房子) */
const MISMATCH_YEARS = 1;

export const STAGE_LABEL: Record<Stage, string> = { presale: "預售中", new: "新成屋", used: "中古屋", ended: "預售已結束" };

/** 日期往後(負數往前)幾年,皆為 YYYY-MM-DD */
export const addYears = (iso: string, years: number) => `${String(+iso.slice(0, 4) + years).padStart(4, "0")}${iso.slice(4, 10)}`;
function fullYears(from: string, to: string): number {
  const n = +to.slice(0, 4) - +from.slice(0, 4);
  return to.slice(5, 10) < from.slice(5, 10) ? n - 1 : n;
}

/**
 * @param completions 可能的完工日,可信度高的排前面
 * @param presaleDates 有效預售成交日(不含解約)
 * @param today 今天
 * @param dataDate 資料裡最新的成交日。實登晚一兩個月才公布,「近兩年」要從這天往回算
 */
export function projectStage(completions: Completion[], presaleDates: string[], today: string, dataDate: string): ProjectStage {
  const last = presaleDates.reduce<string | null>((a, b) => (a == null || b > a ? b : a), null);
  const done = completions.find((c) => {
    if (!c.yearOnly && c.date > today) return false;
    const limit = addYears(c.date, MISMATCH_YEARS + (c.yearOnly ? 1 : 0));   // 只知道年份的,從那年年底起算
    return presaleDates.filter((d) => d > limit).length * 2 <= presaleDates.length;
  });
  if (done) {
    // 只知道年份時以年中計
    const from = done.yearOnly ? `${done.date.slice(0, 4)}-07-01` : done.date;
    const age = Math.max(0, fullYears(from, today));
    return { stage: age < NEW_YEARS ? "new" : "used", completed: done.date, year_only: done.yearOnly, age, last_presale: last };
  }
  const selling = last != null && last >= addYears(dataDate, -SELLING_YEARS);
  return { stage: selling ? "presale" : "ended", completed: null, year_only: false, age: null, last_presale: last };
}

/** 建案頁與面板上的一句話 */
export function stageText(s: ProjectStage): string {
  if (s.stage === "used") return `中古屋，${s.year_only ? "約 " : ""}${s.age} 年`;
  if (s.stage === "ended" && s.last_presale) return `預售已結束，最後成交 ${s.last_presale.slice(0, 4)} 年`;
  return STAGE_LABEL[s.stage];
}
