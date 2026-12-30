import { useEffect, useRef, useState } from 'react'

// Resting offsets of the rear shell per tier; the rim lands exactly on them.
const REST = [[0, 0], [17, -6], [39, -14]]
// Flight peaks per strength: x, y, rotation, artwork. The front cover hides every launch and landing.
const SHEETS = [
  [],
  [[178, 24, -10, 0], [236, 22, 13, 1], [302, 72, 48, 2]],
  [
    [66, 16, -27, 2], [112, 10, -16, 0], [160, 7, -5, 1], [210, 8, 8, 0], [258, 12, 23, 2],
    [300, 44, 43, 0], [311, 100, 66, 1], [310, 156, 84, 0], [308, 210, 101, 2],
  ],
]
// Seam x, y, angle, reach.
const RAYS = [
  [58, 42, -118, 46], [89, 42, -106, 60], [136, 42, -95, 54], [185, 42, -84, 62], [236, 42, -68, 62],
  [276, 50, -45, 70], [286, 84, -20, 52], [286, 130, -5, 54], [286, 184, 10, 48], [286, 228, 24, 42],
]
const INKS = ['var(--dj-spark)', 'var(--green)', 'var(--good)']
const PAPERS = ['#fffaf0', '#f3e6cc', '#fbf0da']
const PAGE = 'M-20-23Q-20-26-17-26H10L20-16V23Q20 26 17 26H-17Q-20 26-20 23Z'
const FOLDER = 'M-20-22Q-20-26-16-26H-5Q-3-26-2-24L0-20H16Q20-20 20-16V22Q20 26 16 26H-16Q-20 26-20 22Z'
const FOLDER_TAB = 'M-20-12V-22Q-20-26-16-26H-5Q-3-26-2-24L0-20H16Q20-20 20-16V-12Z'
const RIM = 'M15 96V68A28 28 0 0 1 43 40H261A28 28 0 0 1 289 68V246Q288 120 281 72A24 24 0 0 0 259 49Q150 44 43 44A24 24 0 0 0 19 68Z'
const SEAM = 'M40 42Q170 31 261 35Q294 36 294 68Q299 160 287 245L262 226V84L240 62Z'
const CREST = 'M-57-57A80.6 80.6 0 0 1 57 57A81.6 81.6 0 0 0-57-57Z'
const SNAP = 'cubic-bezier(.12,.8,.2,1)'
const SUCK = 'cubic-bezier(.7,0,.9,.45)'

const place = (x, y, turn, sx, sy) =>
  `translate(${x}px,${y}px) rotate(${turn}deg) scale(${sx},${sy})`

function paper(kind) {
  const body = kind ? FOLDER : PAGE
  return <>
    <path d={body} transform="translate(1 1.5)" fill="var(--vinyl-rim)" opacity=".25" />
    <path d={body} fill={PAPERS[kind]} stroke="var(--vinyl-rim)" strokeOpacity=".5" strokeWidth=".8" />
    {kind
      ? <path d={FOLDER_TAB} fill={INKS[kind]} />
      : <path d="M10-26V-19Q10-16 13-16H20Z" fill="#e2cfa8" />}
    <path d="M-13-4H13M-13 3H10M-13 10H2" fill="none" stroke="var(--vinyl-rim)" strokeOpacity=".4" strokeWidth="2" strokeLinecap="round" />
    {!kind && <rect x="-14" y="-18" width="15" height="5" rx="2.5" fill={INKS[1]} />}
    <circle cx="12" cy="17" r="3.6" fill={INKS[kind]} />
  </>
}

function sheetFrames([x, y, rot], i, size, opening) {
  const side = x > 289
  const home = side ? [238, Math.max(86, y + (130 - y) * 0.35)] : [x + (190 - x) * 0.35, 92]
  const spin = (i % 2 ? -1 : 1) * (17 + (i % 3) * 5)
  const tucked = (turn, sx, sy) => place(...home, turn, sx * size, sy * size)
  // Sway runs along the seam, drop falls back through it.
  const air = (sway, drop, turn, sx) =>
    place(side ? x - drop : x + sway, side ? y + sway : y + drop, turn, sx * size, size)
  const frames = opening ? [
    { transform: tucked(rot * 0.2 - spin * 2, 0.6, 0.6), easing: SNAP },
    { offset: 0.3, transform: air(0, 0, rot, 1), easing: 'ease-in-out' },
    { offset: 0.47, transform: air(7, 5, rot + spin * 0.5, 0.7), easing: 'ease-in-out' },
    { offset: 0.64, transform: air(-8, 13, rot - spin * 0.65, 0.96), easing: 'ease-in-out' },
    { offset: 0.8, transform: air(5, 27, rot + spin * 0.3, 0.8), easing: 'cubic-bezier(.45,0,.5,1)' },
    { transform: tucked(rot * 0.3, 1, 1) },
  ] : [
    { transform: tucked(rot * 0.3, 0.8, 0.8), easing: SNAP },
    { offset: 0.32, transform: air(0, 9, rot, 1), easing: 'ease-in-out' },
    { offset: 0.48, transform: air(-4, 6, rot - spin * 0.4, 0.85), easing: SUCK },
    { transform: tucked(rot * 0.2 + spin * 2, 0.3, 1.05) },
  ]
  return frames.map((frame) => ({ ...frame, opacity: 1 }))
}

function rimFrames(from, to, opening) {
  // Tilt hinges on the lower-left corner so the upper right whips hardest.
  const shell = (x, y, tilt = 0) =>
    `translate(${x + 15}px,${y + 283}px) rotate(${tilt}deg) translate(-15px,-283px)`
  const [fx, fy] = from
  const [tx, ty] = to
  return opening ? [
    { transform: shell(fx, fy), opacity: 1, easing: 'ease-out' },
    { offset: 0.1, transform: shell(fx * 0.7 - 4, fy * 0.7 + 3, 0.6), easing: SNAP },
    { offset: 0.36, transform: shell(tx * 1.3, ty * 1.3, -1.6), easing: 'ease-in-out' },
    { offset: 0.56, transform: shell(tx * 0.86, ty * 0.86, 0.5), easing: 'ease-in-out' },
    { offset: 0.74, transform: shell(tx * 1.06, ty * 1.06, -0.3), easing: 'ease-in-out' },
    { offset: 0.86, transform: shell(tx, ty), opacity: 1 },
    { transform: shell(tx, ty), opacity: 0 },
  ] : [
    { transform: shell(fx, fy), opacity: 0 },
    { offset: 0.14, transform: shell(fx + 4, fy - 2, -0.5), opacity: 1, easing: SUCK },
    { offset: 0.62, transform: shell(tx, ty), easing: 'ease-out' },
    { offset: 0.74, transform: shell(tx + 6, ty - 4, -0.4), easing: 'ease-in' },
    { offset: 0.88, transform: shell(tx, ty), opacity: 1 },
    { transform: shell(tx, ty), opacity: 0 },
  ]
}

function choreograph(level, previous) {
  const opening = level > 0 && level >= previous
  const strength = opening ? level : previous
  const big = strength === 2
  const rim = rimFrames(REST[previous] ?? REST[0], REST[level] ?? REST[0], opening)
  const parts = [
    { art: <path d={RIM} fill={INKS[0]} opacity=".5" />, frames: rim, delay: 55, duration: 740 },
    { art: <path d={RIM} fill={INKS[1]} />, frames: rim, delay: 0, duration: 740 },
  ]

  if (strength > 0) {
    const reach = big ? 1 : 0.64
    const crest = [
      { transform: place(258, 62, -24, reach * 0.3, reach * 0.3), opacity: 1, easing: SNAP },
      { offset: 0.5, transform: place(258, 62, 0, reach * 0.94, reach * 0.94), opacity: 0.95 },
      { transform: place(258, 62, 6, reach, reach), opacity: 0 },
    ]
    parts.push({
      art: <><path d={CREST} fill={INKS[0]} /><path d={CREST} transform="scale(.84)" fill={INKS[1]} opacity=".8" /></>,
      frames: crest, delay: opening ? 60 : 0, duration: 420, direction: opening ? 'normal' : 'reverse',
    })

    RAYS.slice(big ? 0 : 3, big ? 10 : 7).forEach(([x, y, angle, length], i) => {
      const l = length * (big ? 1 : 0.6)
      const spoke = (slide, sx, sy) =>
        `translate(${x}px,${y}px) rotate(${angle}deg) translate(${slide}px,0px) scale(${sx},${sy})`
      parts.push({
        art: <path d={`M0 0L${l * 0.3}-3.4L${l} 0L${l * 0.3} 3.4Z`} fill={INKS[i % 3]} />,
        // The tail chases the tip, so each ray is spent rather than dimmed.
        frames: [
          { transform: spoke(0, 0.04, 1.3), opacity: 1, easing: SNAP },
          { offset: 0.42, transform: spoke(0, 1, 1), opacity: 1, easing: 'ease-in' },
          { transform: spoke(l, 0.01, 0.2), opacity: 1 },
        ],
        delay: 45 + i * 8, duration: 360, direction: opening ? 'normal' : 'reverse',
      })
    })

    const sheets = SHEETS[strength]
    const middle = sheets.length / 2
    sheets.forEach((sheet, i) => {
      const spread = Math.abs(i - middle)
      parts.push({
        art: paper(sheet[3]),
        frames: sheetFrames(sheet, i, big ? 1 : 0.68, opening),
        delay: opening ? 60 + spread * 22 : (middle - spread) * 14,
        duration: opening ? 800 : 470,
      })
    })
  }

  parts.push({
    art: <path d={SEAM} fill={INKS[0]} />,
    frames: [
      { transform: 'translate(-6px,6px)', opacity: 0, easing: 'ease-out' },
      { offset: 0.25, transform: 'translate(0px,0px)', opacity: 1, easing: 'ease-out' },
      { transform: 'translate(2px,-2px)', opacity: 0 },
    ],
    delay: opening ? 40 : 430, duration: 300,
  })
  return parts
}

export function CasePulse({ level, previous }) {
  const root = useRef(null)
  // Frozen at mount: only the parent's keyed remount may replay the burst.
  const [parts] = useState(() => choreograph(level, previous))

  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    if (reduced.matches) return
    const running = Array.from(root.current.children, (node, i) => {
      const { frames, delay, duration, direction = 'normal' } = parts[i]
      return node.animate(frames, { delay, duration, direction, fill: 'none' })
    })
    const stop = () => running.forEach(animation => animation.cancel())
    reduced.addEventListener('change', stop, { once: true })
    return () => {
      reduced.removeEventListener('change', stop)
      stop()
    }
  }, [parts])

  return (
    <g ref={root} data-case-pulse="" aria-hidden="true" pointerEvents="none">
      {parts.map(({ art }, i) => (
        <g key={i} style={{ opacity: 0, transformBox: 'view-box', transformOrigin: '0 0' }}>{art}</g>
      ))}
    </g>
  )
}
