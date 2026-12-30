import { CasePulse } from './CasePulse.jsx';

// level: 0 = shut, 1 = two papers deep, 2 = full depth.
// The front never moves. The back retreats up and to the right, shrinking a hair with distance.
const BACK = [
  'translate(0px, 0px) scale(1)',
  'translate(17px, -6px) scale(.99)',
  'translate(39px, -14px) scale(.98)',
];
// Side folds: local x 0..100 runs from the front's right edge to the back's.
const SPINE = [0, 0.1415, 0.333].map((s) => `translate(285px, 0px) skewY(-19.6deg) scaleX(${s})`);
// Top opening: local y 0..-1 runs from the front's top edge to the back's.
const MOUTH = [0, 6, 14].map((s) => `translate(0px, 42px) skewX(-70.3deg) scaleY(${s})`);
const TUCKED = [150, 96]; // sheet position fully hidden by the front panel

const mix = (color, pct, base) => `color-mix(in srgb, ${color} ${pct}%, ${base})`;
const GREEN = 'var(--green)';
const CREAM = '#fff8e6';
const INK = mix(GREEN, 30, '#46505a');
const LINING = mix('var(--deck-bottom)', 35, '#080d13');
const PLEATS = [
  ['M0 102L22 109L16 266H0Z', 30],
  ['M22 109L40 103V265.5L16 266Z', 68],
  ['M40 103L62 111L58 263.5L40 265.5Z', 36],
  ['M62 111L80 104V259.5L58 263.5Z', 74],
  ['M80 104L100 100V242Q99 253 80 259.5Z', 46],
];

// The case waits for the paper when shutting and leads it when opening.
const panel = (level, transform) => ({
  transform,
  transformOrigin: '0 0',
  transition: `transform 520ms cubic-bezier(.22,.9,.3,1) ${[240, 80, 0][level]}ms`,
});

// Local origin is the top centre of the sheet, so it tilts around that point.
function Slip({ level, at, tilt, order, children, ...rest }) {
  const out = Boolean(at[level]);
  const [x, y] = at[level] || TUCKED;
  return (
    <g
      {...rest}
      style={{
        transform: `translate(${x}px, ${y}px) rotate(${out ? tilt : 0}deg)`,
        transformOrigin: '0 0',
        opacity: out ? 1 : 0,
        transition: out
          ? `transform 560ms cubic-bezier(.2,.85,.3,1.06) ${130 + order * 55}ms, opacity 60ms linear`
          : `transform 240ms cubic-bezier(.5,0,.8,.5) ${order * 20}ms, opacity 60ms linear 360ms`,
      }}
    >
      {children}
    </g>
  );
}

// Only the right edge and a sliver of the top show, so the ruling and tab hug the right edge.
function Paper({ w, fill = CREAM, tab, tabY = 0, fold }) {
  const r = w / 2;
  const c = fold ? 12 : 3;
  return (
    <>
      <rect x={-r - 1.5} y={fold ? 12 : -1.5} width={w + 3} height="140" rx="4" fill="#000" opacity=".16" />
      <path
        d={`M${3 - r} 0H${r - c}L${r} ${c}V140H${-r}V3Q${-r} 0 ${3 - r} 0Z`}
        fill={fill}
        stroke={mix(INK, 42, CREAM)}
        strokeWidth=".8"
      />
      <Rules x={r - 32} y={fold ? 18 : 8} widths={[30, 28, 30, 29, 30, 28, 30, 29, 30, 28]} />
      {tab && <rect x={r - 2.5} y={tabY} width="6.5" height="14" rx="1.8" fill={tab} />}
      {fold && (
        <path
          d={`M${r - c} 0V${c - 3}Q${r - c} ${c} ${r - c + 3} ${c}H${r}Z`}
          fill="#d6c193"
          stroke={mix(INK, 42, CREAM)}
          strokeWidth=".6"
        />
      )}
    </>
  );
}

function Rules({ x, y, widths, bold }) {
  return (
    <path
      d={widths.map((w, i) => `M${x} ${y + i * 6}h${w}`).join('')}
      stroke={INK}
      strokeWidth={bold ? 3 : 1.8}
      strokeLinecap="round"
      opacity={bold ? 0.85 : 0.42}
    />
  );
}

function Pleats() {
  return (
    <>
      {PLEATS.map(([d, pct]) => (
        <path key={d} d={d} fill={mix(GREEN, pct, '#0a1118')} />
      ))}
      <path
        d="M0 102L22 109L40 103L62 111L80 104L100 100"
        fill="none"
        stroke="var(--vinyl-rim)"
        strokeLinejoin="round"
        opacity=".6"
        vectorEffect="non-scaling-stroke"
      />
    </>
  );
}

export function Briefcase({ level, children, cue = null }) {
  const back = panel(level, BACK[level]);
  const inside = {
    opacity: level ? 1 : 0,
    transition: `opacity 100ms linear ${level ? 0 : 640}ms`,
  };

  return (
    <>
      <g data-case-back style={back}>
        <g data-vm="grip">
          <rect x="104" y="12" width="96" height="45" rx="16" fill="none" stroke="var(--green)" strokeWidth="8" />
        </g>
        <rect x="19" y="42" width="266" height="236" rx="28" fill={mix(GREEN, 78, '#0a1118')} />
      </g>

      <g data-case-opening>
        <g style={inside}>
          <g style={back}>
            <rect x="26" y="48" width="252" height="222" rx="22" fill={LINING} stroke="var(--vinyl-rim)" strokeOpacity=".5" />
            <rect x="32" y="54" width="240" height="210" rx="17" fill="none" stroke={GREEN} strokeDasharray="4 4" opacity=".45" />
          </g>
          <path d="M45 0H258V-1H45Z" style={panel(level, MOUTH[level])} fill={LINING} />
        </g>

        {/* The documents slide diagonally behind the fixed face. Only the leading edges show. */}
        <Slip data-sheet="notes" level={level} at={[null, null, [180, 20]]} tilt={-1.3} order={5}>
          <Paper w={218} fill="#f1e5c9" />
          <Rules x={-100} y={4} widths={[42, 54, 48]} />
        </Slip>
        <Slip data-sheet="letter" level={level} at={[null, null, [233, 24]]} tilt={-.8} order={4}>
          <Paper w={160} fill="#f4e9d0" tab="var(--good)" tabY={29} />
        </Slip>
        <Slip data-sheet="brief" level={level} at={[null, null, [199, 28]]} tilt={.7} order={3}>
          <Paper w={213} fill="#faf0da" tab="var(--dj-spark)" tabY={56} />
        </Slip>
        <Slip data-folder="" level={level} at={[null, null, [197, 38]]} tilt={-.6} order={2}>
          <path
            d="M-104 140V-6Q-104 -11 -99 -11H-58Q-54 -11 -52 -7L-48 0H99Q104 0 104 5V140Z"
            fill={mix('var(--dj-spark)', 38, '#dcb872')}
            stroke={mix('var(--dj-spark)', 30, '#8f6a30')}
            strokeWidth=".8"
          />
          <rect x="-96" y="-7" width="34" height="5" rx="2" fill={CREAM} />
          <path d="M-46 2.5H98" stroke="#fff" strokeLinecap="round" opacity=".45" />
        </Slip>
        <Slip data-sheet="resume" level={level} at={[null, [143, 31], [144, 27]]} tilt={-1.2} order={0}>
          <Paper w={162} />
          <rect x="-73" y="3" width="11" height="13" rx="2" fill={mix(GREEN, 24, CREAM)} />
          <circle cx="-67.5" cy="7" r="2.7" fill={GREEN} />
          <Rules x={-56} y={4} widths={[31, 42, 38]} />
        </Slip>
        <Slip data-sheet="results" level={level} at={[null, [234, 34], [231, 31]]} tilt={1.3} order={1}>
          <Paper w={128} fill="#fffaf0" fold tab="var(--good)" tabY={40} />
          <Rules x={-51} y={4} widths={[28, 20, 25]} />
        </Slip>

        <g style={inside}>
          <g style={panel(level, SPINE[level])}>
            <Pleats />
          </g>
        </g>
      </g>

      {cue && <CasePulse key={cue.id} level={cue.level} previous={cue.previous} />}
      <g data-case-front>
        {children}
      </g>
    </>
  );
}
