export type DealParkingFields = {
  parking_count?: number | null;
  parking_type?: string | null;
  parking_price: number | null;
  parking_area_ping: number | null;
};

export type ParkingInfo = {
  included: boolean;
  known: boolean;
  count: number | null;
  type: string | null;
  price: number;
  area: number;
};

export function getParkingInfo(deal: DealParkingFields): ParkingInfo {
  const rawCount = deal.parking_count;
  const count = rawCount != null && Number.isInteger(Number(rawCount)) && Number(rawCount) >= 0
    ? Number(rawCount)
    : null;
  const price = Math.max(0, Number(deal.parking_price ?? 0));
  const area = Math.max(0, Number(deal.parking_area_ping ?? 0));
  const type = deal.parking_type?.trim() || null;
  const known = count != null;

  return {
    included: known ? count > 0 : price > 0 || area > 0 || type != null,
    known,
    count,
    type,
    price,
    area,
  };
}

/** 房屋坪數=權狀坪數扣掉車位;跟一坪價同一個口徑,所以「坪數×一坪價+車位=總價」 */
export function houseArea(deal: { area_ping: number | null; parking_area_ping: number | null }): number | null {
  if (deal.area_ping == null) return null;
  const area = Number(deal.area_ping) - Math.max(0, Number(deal.parking_area_ping ?? 0));
  return area > 0 ? area : null;
}
