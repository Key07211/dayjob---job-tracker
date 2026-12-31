import { useRef, useState } from 'react';
import { useI18n } from '../../i18n.jsx';
import { FULL, clockOf, daySpan, minutesOf, swing, turned, wrap } from './dial.js';

// One turn a day, midnight at the top. The sun stands where the day begins and the moon where the night does: each can
// be turned along the rim, and the disc turns both. It moves only when it is turned or a time changes.
const STARS = [[-46, -30, 1.6], [-30, -50, 1.1], [-14, -34, 1.3], [6, -54, 1.7], [22, -32, 1.1], [40, -44, 1.4], [52, -18, 1.2], [-56, -8, 1.2], [-32, -12, 1], [32, -8, 1.5], [-20, -60, 1], [58, 6, 1], [-50, 14, 1.4], [-24, 8, 1.1]];
const angle = minutes => minutes / 4;
const spin = minutes => ({ transform: `rotate(${angle(minutes)}deg)` });
const KEYS = { ArrowRight: 15, ArrowUp: 15, ArrowLeft: -15, ArrowDown: -15, PageUp: 60, PageDown: -60 };

function Sun() {
  return <g className="dial-sun"><circle r="6" />{Array.from({ length: 8 }, (_, i) => <path key={i} d="M0 -8.4V-11" transform={`rotate(${i * 45})`} />)}</g>;
}
const Moon = () => <path className="dial-moon" d="M3.5 -8A8.6 8.6 0 1 0 8.4 3.6A7.2 7.2 0 0 1 3.5 -8Z" />;

// hours: { day, night }. fixed: 'day' or 'night' when the clock does not lead: the disc is all one and cannot be turned.
// onTurn(hours) while it is held, onDone(hours | null) when it is let go.
export function DayDial({ hours, fixed = null, now, onTurn, onDone }) {
  const { t } = useI18n();
  const [held, setHeld] = useState(null);
  const drag = useRef(null);
  const last = useRef(null);

  // The angles run on past a full turn, so the disc takes the short way round and never spins back through the day.
  const span = daySpan(hours);
  const begin = minutesOf(hours.day);
  const day = last.current === null ? begin : last.current + swing(wrap(last.current), begin);
  last.current = day;
  const noon = day + span / 2;
  const from = fixed === 'day' ? noon - FULL / 2 : fixed === 'night' ? noon : day;
  const length = fixed === 'day' ? FULL : fixed === 'night' ? 0 : span;
  const night = day + span;

  const at = event => {
    const box = event.currentTarget.getBoundingClientRect();
    const [x, y] = [event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2];
    return { minutes: Math.atan2(x, -y) / (2 * Math.PI) * FULL, near: Math.hypot(x, y) < box.width * .06 };
  };
  const down = event => {
    if (fixed || event.button !== 0 || drag.current) return;
    const what = event.target.closest('[data-turn]')?.dataset.turn || 'both';
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, what, start: hours, at: at(event).minutes, by: 0, hours };
    setHeld(what);
  };
  const move = event => {
    const grip = drag.current;
    if (!grip || grip.id !== event.pointerId) return;
    const { minutes, near } = at(event);
    if (near) return;
    grip.by += swing(grip.at, minutes);
    grip.at = minutes;
    const next = turned(grip.start, grip.what, grip.by);
    if (next.day === grip.hours.day && next.night === grip.hours.night) return;
    grip.hours = next;
    onTurn(next);
  };
  const up = event => {
    const grip = drag.current;
    if (!grip || grip.id !== event.pointerId) return;
    drag.current = null;
    setHeld(null);
    const changed = grip.hours.day !== grip.start.day || grip.hours.night !== grip.start.night;
    onDone(event.type === 'pointerup' && changed ? grip.hours : null);
  };
  const key = what => event => {
    if (!KEYS[event.key] || drag.current) return;
    event.preventDefault();
    onDone(turned(hours, what, KEYS[event.key]));
  };

  // The marks near what is held stand taller, like grass under a hand.
  const pull = minute => {
    if (!held) return 1;
    const off = Math.min(...[held !== 'night' && day, held !== 'day' && night].filter(Number.isFinite).map(place => Math.abs(swing(place, minute))));
    return 1 + Math.max(0, 1 - off / 150) * .9;
  };
  const handle = (what, minutes, label, icon) => (
    <g className={`dial-hand${held === what || held === 'both' ? ' held' : ''}`} data-turn={what} style={spin(minutes)} role="slider" tabIndex={fixed ? -1 : 0} aria-label={label}
      aria-hidden={fixed ? true : undefined} aria-valuemin={0} aria-valuemax={FULL - 1} aria-valuenow={wrap(minutes)} aria-valuetext={clockOf(minutes)} onKeyDown={key(what)}>
      <g transform="translate(0 -83)"><g className="dial-grip">
        <circle r="21" fill="transparent" /><circle r="17" className="dial-focus" /><circle r="13.5" className="dial-knob" />
        {what === 'night' ? <g className="dial-turning" style={spin(-minutes)}>{icon}</g> : icon}
      </g></g>
    </g>
  );
  return (
    <svg className={`set-dial${held ? ' turning' : ''}${fixed ? ' fixed' : ''}`} viewBox="-100 -100 200 200" role="group" aria-label={t('白天与黑夜', 'Day and night')} data-turn="both"
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <circle r="97" className="art-box" strokeWidth="3" />
      <circle r="66" className="dial-night" />
      <g className="dial-turning" style={spin(noon)}><g transform="rotate(180)">{STARS.map(([x, y, r], i) => <circle key={i} cx={x} cy={y} r={r} className="dial-star" style={{ transitionDelay: held ? `${i * 23}ms` : '0ms' }} />)}</g></g>
      <circle r="33" className="dial-day" pathLength={FULL} style={{ ...spin(from - FULL / 4), strokeDasharray: `${length} ${FULL}` }} />
      {[[day, 'dawn'], [night, 'dusk']].map(([place, name]) => [100, 44].map(wide => (
        <circle key={name + wide} r="33" className="dial-glow" pathLength={FULL} strokeDasharray={`${wide} ${FULL}`} style={spin(place - wide / 2 - FULL / 4)} />)))}
      {Array.from({ length: 24 }, (_, h) => (h % 6
        ? <g key={h} transform={`rotate(${h * 15}) translate(0 -89)`}><path d="M0 -3V3" className="dial-tick" style={{ transform: `scaleY(${pull(h * 60).toFixed(2)})` }} /></g>
        : <text key={h} className="dial-hour" x={(83 * Math.sin(h * Math.PI / 12)).toFixed(1)} y={(-83 * Math.cos(h * Math.PI / 12) + 4.6).toFixed(1)}>{h}</text>))}
      <g style={spin(now)}><path d="M0 -10V-60" className="dial-now-edge" /><path d="M0 -10V-60" className="dial-now" /></g>
      {handle('day', day, t('白天从', 'Day from'), <Sun />)}
      {handle('night', night, t('黑夜从', 'Night from'), <Moon />)}
      <circle r="30" className="dial-hub" />
      <g className="dial-said" aria-hidden="true">{held === 'both' ? <><text y="-3">{hours.day}</text><text y="13">{hours.night}</text></> : <text y="6" className="one">{held === 'night' ? hours.night : hours.day}</text>}</g>
    </svg>
  );
}
