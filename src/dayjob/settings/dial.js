// The day and night dial's arithmetic, in minutes of one day. A drag is worked out from where it began, so a handle
// pushed along by the other one comes back when the drag does.
export const FULL = 1440;
export const STEP = 15;
export const GAP = 60;

const snap = minutes => Math.round(minutes / STEP) * STEP;
export const wrap = minutes => ((minutes % FULL) + FULL) % FULL;
export const minutesOf = time => { const [h, m] = String(time).split(':').map(Number); return (h || 0) * 60 + (m || 0); };
export const clockOf = minutes => { const at = wrap(minutes); return `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`; };

// How long the day lasts: the same two times mean always day.
export const daySpan = ({ day, night }) => wrap(minutesOf(night) - minutesOf(day)) || FULL;

// The shorter way from one angle on the dial to another, in minutes.
export const swing = (from, to) => wrap(to - from + FULL / 2) - FULL / 2;

// what: 'day' or 'night' (one handle), 'both' (the whole disc, the day keeps its length). by: minutes turned since
// the drag began. The two times stay an hour apart; the one that is held pushes the other.
export function turned(start, what, by) {
  const day = minutesOf(start.day);
  const night = day + daySpan(start);
  if (what === 'both') return { day: clockOf(day + snap(by)), night: clockOf(night + snap(by)) };
  const held = snap((what === 'day' ? day : night) + by);
  const span = Math.min(FULL - GAP, Math.max(GAP, what === 'day' ? night - held : held - day));
  return what === 'day' ? { day: clockOf(held), night: clockOf(held + span) } : { day: clockOf(held - span), night: clockOf(held) };
}
