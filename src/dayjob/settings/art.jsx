// The drawings on the settings screens. Each shows a setting's value as it stands now; none of them moves by itself.
const point = (cx, cy, r, turn) => `${(cx + r * Math.sin(turn)).toFixed(1)} ${(cy - r * Math.cos(turn)).toFixed(1)}`;
const rad = degrees => degrees * Math.PI / 180;

// Strong matches: a level meter whose needle stands at the line, the part over it in yellow.
export function Meter({ value }) {
  const turn = share => rad(-46 + 92 * share / 100);
  const at = Math.min(100, Math.max(0, Number(value) || 0));
  const arc = (from, to) => `M${point(110, 118, 97, turn(from))}A97 97 0 0 1 ${point(110, 118, 97, turn(to))}`;
  return (
    <svg className="set-meter" viewBox="0 0 220 140" aria-hidden="true">
      <rect x="2" y="2" width="216" height="136" rx="16" className="art-box" strokeWidth="4" />
      <path d={arc(0, at)} className="art-dim" strokeWidth="4" /><path d={arc(at, 100)} className="art-ring" strokeWidth="7" />
      {Array.from({ length: 11 }, (_, i) => <path key={i} d={`M${point(110, 118, 92, turn(i * 10))}L${point(110, 118, i % 2 ? 80 : 74, turn(i * 10))}`} className="art-ink" strokeWidth={i % 2 ? 2 : 3} />)}
      <g className="set-needle" style={{ transform: `rotate(${-46 + 92 * at / 100}deg)` }}><path d="M110 118V34" className="art-main" strokeWidth="4" strokeLinecap="round" /></g>
      <circle cx="110" cy="118" r="11" className="art-disc" />
    </svg>
  );
}

// Day and night by the clock: noon at the bottom, midnight at the top, one turn a day.
export function DayDial({ day, night }) {
  const turn = time => { const [h, m] = String(time).split(':').map(Number); return ((h || 0) + (m || 0) / 60) / 24 * 2 * Math.PI; };
  const [from, to] = [turn(day), turn(night)];
  const wide = (to - from + 2 * Math.PI) % (2 * Math.PI) > Math.PI ? 1 : 0;
  const slice = (a, b, large) => `M80 80L${point(80, 80, 62, a)}A62 62 0 ${large} 1 ${point(80, 80, 62, b)}Z`;
  return (
    <svg className="set-dial" viewBox="0 0 160 160" aria-hidden="true">
      <circle cx="80" cy="80" r="78" className="art-box" strokeWidth="3" />
      <circle cx="80" cy="80" r="62" fill="#1E2B38" />{day === night ? null : <path d={slice(from, to, wide)} fill="#F9D77E" />}
      {Array.from({ length: 24 }, (_, h) => <path key={h} d={`M${point(80, 80, 74, h / 12 * Math.PI)}L${point(80, 80, h % 6 ? 70 : 66, h / 12 * Math.PI)}`} className="art-dim" strokeWidth="2" />)}
      <circle cx="80" cy="80" r="7" className="art-steel" />
    </svg>
  );
}

// Dayjob and the two Claude apps: a cable runs to each one that is connected.
export function Cables({ clients }) {
  const box = (x, y, name) => <g key={name}><rect x={x} y={y} width="200" height="74" rx="16" className="art-box" strokeWidth="3" /><text x={x + 100} y={y + 44} textAnchor="middle" className="art-text">{name}</text></g>;
  const jack = (x, y) => <g key={`${x}${y}`}><circle cx={x} cy={y} r="17" className="art-steel" /><circle cx={x} cy={y} r="8" className="art-disc" /></g>;
  const plug = (x, y) => <g key={`p${x}${y}`}><rect x={x} y={y - 11} width="36" height="22" rx="5" className="art-disc" /><path d={`M${x + 22} ${y - 11}V${y + 11}`} className="art-ring" strokeWidth="4" /></g>;
  const ends = clients.map(({ name, on }, i) => ({ name, on, y: clients.length === 1 ? 116 : i ? 173 : 57 }));
  const live = ends.filter(end => end.on);
  return (
    <svg className="set-cables" viewBox="0 0 724 240" aria-hidden="true">
      {box(2, 79, 'Dayjob')}{ends.map(end => box(520, end.y - 37, end.name))}{jack(202, 116)}{ends.map(end => jack(520, end.y))}
      {live.map(end => <g key={end.name}><path d={`M236 116C320 ${end.y + 66} 360 ${end.y + 74} 476 ${end.y}`} className="art-cable" strokeWidth="13" /><path d={`M236 116C320 ${end.y + 66} 360 ${end.y + 74} 476 ${end.y}`} className="art-wire" strokeWidth="8" /></g>)}
      {live.length ? plug(202, 116) : null}{live.map(end => plug(484, end.y))}
    </svg>
  );
}

const BARS = [12, 22, 34, 40, 30, 20, 28, 36, 24, 14];
const DOTS = [1, 2, 4, 5, 3, 2, 3, 4, 2];
// The three waves across a page's top while music plays, standing still.
export function WaveArt({ kind }) {
  return (
    <svg className="set-wave" viewBox="0 0 140 50" aria-hidden="true">
      {kind === 'beam' ? BARS.map((h, i) => <rect key={i} x={8 + i * 13} y={44 - h} width="8" height={h} rx="2" className="art-fill" />)
        : kind === 'dots' ? DOTS.flatMap((h, i) => Array.from({ length: 5 }, (_, j) => <circle key={`${i}${j}`} cx={14 + i * 14} cy={42 - j * 9} r="3.2" className="art-fill" opacity={j < h ? 1 : .22} />))
          : <path d="M4 25C20 25 22 8 38 8S54 42 70 42 86 12 102 12 118 25 136 25" className="art-main" strokeWidth="5" strokeLinecap="round" />}
    </svg>
  );
}
