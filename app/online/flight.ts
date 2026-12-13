type Point = { x: number; y: number };
export type Series = { from: string; to: string; at: number; count: number };

export function nextSeries(prev: Series | undefined, from: string, to: string, at: number): Series {
  const again = prev && prev.from === from && prev.to === to && at >= prev.at && at - prev.at <= 4000;
  return { from, to, at, count: again ? Math.min(3, prev.count + 1) : 1 };
}

export function flight(p: Point, q: Point, width: number, height: number) {
  const distance = Math.hypot(q.x - p.x, q.y - p.y);
  const clamp = (v: number, size: number) => Math.max(28, Math.min(size - 28, v));
  // Bow down between two seats on the top rail.
  const up = Math.min(p.y, q.y) - 28;
  const down = height - 28 - Math.max(p.y, q.y);
  const lift = Math.min(140, 50 + distance * 0.35);
  const arc = up < 55 && down > up ? -Math.min(down, lift) : Math.min(lift, Math.max(up, Math.abs(q.y - p.y) / 4));
  const frames = Array.from({ length: 17 }, (_, k) => {
    const s = k / 16;
    const x = clamp(p.x + (q.x - p.x) * s, width);
    const y = clamp(p.y + (q.y - p.y) * s - 4 * arc * s * (1 - s), height);
    const scale = 0.8 + 0.4 * Math.sin(Math.PI * s);
    return { x, y, transform: `translate(${x}px, ${y}px) rotate(${540 * s}deg) scale(${scale})` };
  });
  return { frames, duration: Math.round(960 + Math.min(640, distance * 1.35)) };
}
