// 房數帶:格局篩選的統一定義(0房套房歸入 1)
export const ROOM_BANDS = ["1", "2", "3", "4p"] as const;
export type RoomBand = (typeof ROOM_BANDS)[number];
export type RoomFilter = "all" | RoomBand;

export const ROOM_LABEL: Record<RoomFilter, string> = {
  all: "不限格局", "1": "1房", "2": "2房", "3": "3房", "4p": "4房+",
};

export const roomBand = (rooms: number | null): RoomBand | null =>
  rooms == null ? null : rooms <= 1 ? "1" : rooms === 2 ? "2" : rooms === 3 ? "3" : "4p";
