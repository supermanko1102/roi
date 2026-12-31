import type { Camera } from "@/lib/island-blocks";

// 鏡頭怎麼從一個地方飛到另一個地方。純運算,每一格的位置由 island-world 來問。

/** 拉高的程度:越大越會先退後看全景再降落 */
const ARC = 1.2;
const MIN_MS = 460, MAX_MS = 1700;

/**
 * 平移與縮放一起走的最短路徑(van Wijk & Nuij 2003):遠的地方先拉高、平移、再降落,
 * 目的地在畫面上只會越來越靠近中央。分開逼近位置與遠近的話,拉近時目的地會先被甩出畫面。
 */
export function route(a: Camera, b: Camera): { length: number; at: (t: number) => Camera } {
  const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), up = ARC * ARC;
  if (d < Math.min(a.w, b.w) * 1e-4) {
    const depth = Math.log(b.w / a.w);
    return { length: Math.abs(depth) / ARC, at: (t) => ({ x: a.x + dx * t, y: a.y + dy * t, w: a.w * Math.exp(depth * t) }) };
  }
  const b0 = (b.w * b.w - a.w * a.w + up * up * d * d) / (2 * a.w * up * d), b1 = (b.w * b.w - a.w * a.w - up * up * d * d) / (2 * b.w * up * d);
  const r0 = -Math.asinh(b0), r1 = -Math.asinh(b1), length = (r1 - r0) / ARC, c0 = Math.cosh(r0), s0 = Math.sinh(r0);
  return {
    length,
    at: (t) => {
      if (t >= 1) return { ...b };
      const r = ARC * length * t + r0, u = (a.w / (up * d)) * (c0 * Math.tanh(r) - s0);
      return { x: a.x + dx * u, y: a.y + dy * u, w: (a.w * c0) / Math.cosh(r) };
    },
  };
}

/** 起步與降落都是慢的。push=起步時已經有的速度(飛到一半改去別的地方時不會先停一下) */
export const glide = (t: number, push = 0) => push * (t * t * t - 2 * t * t + t) + t * t * (3 - 2 * t);
const speed = (t: number, push: number) => push * (3 * t * t - 4 * t + 1) + 6 * t * (1 - t);

export class Flight {
  private spent = 0;
  private readonly path: ReturnType<typeof route>;
  readonly ms: number;
  private push: number;

  constructor(readonly from: Camera, readonly to: Camera, before?: Flight | null) {
    this.path = route(from, to);
    this.ms = Math.min(MAX_MS, MIN_MS + this.path.length * 290);
    // 同一個方向(都在拉近或都在拉遠)才沿用原本的速度
    const same = before && (before.to.w - before.from.w) * (to.w - from.w) >= 0;
    this.push = same && this.path.length > 0.01 ? Math.min(2.6, (before.pace * this.ms) / this.path.length) : 0;
  }
  /** 目前走到幾成 */
  get done() { return this.spent >= this.ms ? 1 : glide(this.spent / this.ms, this.push); }
  /** 每毫秒走多少路 */
  private get pace() { return this.spent >= this.ms ? 0 : (speed(this.spent / this.ms, this.push) * this.path.length) / this.ms; }
  step(dt: number): Camera { this.spent = Math.min(this.ms, this.spent + dt); return this.path.at(this.done); }
  /** 換了一張比例尺不同的圖:走到一半的路線跟著換算 */
  moved(scale: number, dx: number, dy: number): Flight {
    const to = (c: Camera) => ({ x: c.x * scale + dx, y: c.y * scale + dy, w: c.w * scale });
    const next = new Flight(to(this.from), to(this.to));
    next.spent = this.spent; next.push = this.push;
    return next;
  }
}
