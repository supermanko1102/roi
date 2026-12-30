// 新古屋的屋齡範圍：目前屋齡 1–10 年。
// 0 年新成屋與屋齡不明案件不混入，避免各支 ETL 各自漂移。
// 名稱沿用自租金池；租約已於 2026-12 停用，現在是 compute-stats 算「預售比新古屋貴多少」時用。
export const MIN_RENT_BUILDING_AGE = 1;
export const MAX_RENT_BUILDING_AGE = 10;

