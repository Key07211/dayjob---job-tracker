// The patch cable of the connection screen: a row of small weights tied together between two jacks. It hangs by its
// own weight, follows the hand that holds it and swings back when let go. Its far end is a plug that can be moved: it
// glides to line.end when one is set.
const JOINTS = 18;
const WEIGHT = 2400;
const TICK = 1 / 120;
const TIES = 24;

export function rope(from, to, slack = 1.12) {
  const at = Array.from({ length: JOINTS }, (_, i) => {
    const k = i / (JOINTS - 1);
    const x = from.x + (to.x - from.x) * k;
    const y = from.y + (to.y - from.y) * k;
    return { x, y, px: x, py: y };
  });
  return { at, tie: Math.hypot(to.x - from.x, to.y - from.y) * slack / (JOINTS - 1), rest: 0 };
}

// One small step. hold: { joint, x, y }, the joint in the hand and where the hand is.
function tick(line, hold, keep) {
  const { at, tie } = line;
  const last = at.length - 1;
  const fixed = i => i === 0 || i === last || i === hold?.joint;
  let moved = 0;
  if (line.end) {
    const p = at[last];
    p.px = p.x;
    p.py = p.y;
    p.x += (line.end.x - p.x) * line.end.pull;
    p.y += (line.end.y - p.y) * line.end.pull;
  }
  for (let i = 1; i < last; i++) {
    const p = at[i];
    const vx = (p.x - p.px) * keep;
    const vy = (p.y - p.py) * keep;
    p.px = p.x;
    p.py = p.y;
    if (i === hold?.joint) { p.x += (hold.x - p.x) * .3; p.y += (hold.y - p.y) * .3; } else { p.x += vx; p.y += vy + WEIGHT * TICK * TICK; }
  }
  for (let n = 0; n < TIES; n++) {
    for (let i = 0; i < last; i++) {
      const a = at[i];
      const b = at[i + 1];
      const far = Math.hypot(b.x - a.x, b.y - a.y) || 1e-6;
      const [fa, fb] = [fixed(i), fixed(i + 1)];
      if (fa && fb) continue;
      const off = (far - tie) / far * (fa || fb ? 1 : .5);
      if (!fa) { a.x += (b.x - a.x) * off; a.y += (b.y - a.y) * off; }
      if (!fb) { b.x -= (b.x - a.x) * off; b.y -= (b.y - a.y) * off; }
    }
  }
  for (const p of at) moved = Math.max(moved, Math.abs(p.x - p.px), Math.abs(p.y - p.py));
  return moved;
}

// -> whether it still moves. Left alone for a moment, it is at rest.
export function swing(line, seconds, hold = null) {
  for (let left = Math.min(seconds, .05); left > 0; left -= TICK) line.rest = tick(line, hold, .993) < .03 ? line.rest + TICK : 0;
  return Boolean(hold) || line.rest < .2;
}

export function hang(line) {
  for (let i = 0; i < 900; i++) tick(line, null, .94);
  for (const p of line.at) { p.px = p.x; p.py = p.y; }
  return line;
}

// How far the plug can go from the near end before the cable is taut.
export const reach = line => line.tie * (line.at.length - 1);
export function within(line, { x, y }) {
  const a = line.at[0];
  const far = Math.hypot(x - a.x, y - a.y);
  const most = reach(line) * .99;
  return far <= most ? { x, y } : { x: a.x + (x - a.x) * most / far, y: a.y + (y - a.y) * most / far };
}

// The joint nearest to a point, never one of the two ends.
export function jointAt({ at }, x, y) {
  let best = 1;
  for (let i = 2; i < at.length - 1; i++) if (Math.hypot(at[i].x - x, at[i].y - y) < Math.hypot(at[best].x - x, at[best].y - y)) best = i;
  return best;
}

export function pathOf({ at }) {
  const n = value => value.toFixed(1);
  let d = `M${n(at[0].x)} ${n(at[0].y)}`;
  for (let i = 1; i < at.length - 2; i++) d += `Q${n(at[i].x)} ${n(at[i].y)} ${n((at[i].x + at[i + 1].x) / 2)} ${n((at[i].y + at[i + 1].y) / 2)}`;
  const [a, b] = at.slice(-2);
  return `${d}Q${n(a.x)} ${n(a.y)} ${n(b.x)} ${n(b.y)}`;
}
