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
