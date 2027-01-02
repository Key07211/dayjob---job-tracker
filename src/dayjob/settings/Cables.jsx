import { useEffect, useMemo, useRef } from 'react';
import { hang, jointAt, pathOf, rope, swing, within } from './rope.js';

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const PLUG = 36;
// Where a plug that is out lies, from its place in the jack; and how near to the jack a plug let go of goes in.
const OUT = { x: -62, y: 12 };
const CATCH = 44;

// One agent's cable. It can be pulled anywhere, and its plug can be drawn out of the jack or put in: onPlug(true or
// false) is told when the hand lets go, or when the plug is pressed without moving. It moves only while it is held or
// still swinging. from: the near end; jack: where the plug's back sits when it is in.
function Cable({ from, jack, plugged, busy, onPlug }) {
  const start = useMemo(() => rope(from, jack), [from.x, from.y, jack.x, jack.y]);
  const group = useRef(null);
  const now = useRef({});
  Object.assign(now.current, { plugged, busy, onPlug });
  const rest = on => (on ? jack : { x: jack.x + OUT.x, y: jack.y + OUT.y });
  useEffect(() => {
    const node = group.current;
    const svg = node.ownerSVGElement;
    const plug = node.querySelector('.set-plug');
    const socket = svg.querySelector(`[data-jack="${node.dataset.end}"]`);
    const at = rest(now.current.plugged);
    const line = { ...start, at: start.at.map(p => ({ ...p })), end: { ...at, pull: 1 } };
    hang(line);
    let hold = null;
    let raf = 0;
    let last = 0;
    const paint = () => {
      const d = pathOf(line);
      const tip = line.at.at(-1);
      node.querySelectorAll('path[data-line]').forEach(path => path.setAttribute('d', d));
      plug.setAttribute('transform', `translate(${tip.x.toFixed(1)} ${tip.y.toFixed(1)})`);
    };
    const frame = time => {
      const more = swing(line, (time - last) / 1000, hold?.joint ? hold : null);
      last = time;
      paint();
      raf = more || hold ? requestAnimationFrame(frame) : 0;
    };
    const go = () => { line.rest = 0; if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } };
    const settle = on => {
      line.end = { ...rest(on), pull: .12 };
      if (!calm()) return go();
      cancelAnimationFrame(raf);
      raf = 0;
      line.end.pull = 1;
      hang(line);
      paint();
    };
    const spot = event => {
      const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM().inverse());
      const { width, height } = svg.viewBox.baseVal;
      return { x: Math.min(width - 12, Math.max(12, x)), y: Math.min(height - 12, Math.max(12, y)) };
    };
    const near = () => Math.hypot(line.end.x - jack.x, line.end.y - jack.y) < CATCH;
    const down = event => {
      if (event.button !== 0 || hold) return;
      event.preventDefault();
      node.setPointerCapture(event.pointerId);
      const point = spot(event);
      if (plug.contains(event.target) && now.current.onPlug && !now.current.busy) {
        const tip = line.at.at(-1);
        hold = { id: event.pointerId, plug: true, from: point, dx: tip.x - point.x, dy: tip.y - point.y, far: 0 };
      } else hold = { id: event.pointerId, joint: jointAt(line, point.x, point.y), ...point };
      node.classList.add('held');
      go();
    };
    const move = event => {
      if (hold?.id !== event.pointerId) return;
      const point = spot(event);
      if (!hold.plug) { Object.assign(hold, point); return; }
      hold.far = Math.max(hold.far, Math.hypot(point.x - hold.from.x, point.y - hold.from.y));
      line.end = { ...within(line, { x: point.x + hold.dx, y: point.y + hold.dy }), pull: .5 };
      socket?.classList.toggle('near', near());
    };
    const up = event => {
      if (hold?.id !== event.pointerId) return;
      const held = hold;
      hold = null;
      node.classList.remove('held');
      socket?.classList.remove('near');
      const was = now.current.plugged;
      // Pressed without moving, the plug changes sides; a pull that was cut short changes nothing.
      const on = !held.plug || event.type === 'pointercancel' ? was : held.far < 5 ? !was : near();
      settle(on);
      if (on !== was) now.current.onPlug(on);
    };
    node.addEventListener('pointerdown', down);
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', up);
    now.current.settle = on => { if (!hold?.plug) settle(on); };
    paint();
    // It drops into place.
    if (!calm()) {
      line.at.forEach((p, i) => { if (i && i < line.at.length - 1) { p.y -= 34 * Math.sin(Math.PI * i / (line.at.length - 1)); p.py = p.y; } });
      go();
    }
    return () => {
      cancelAnimationFrame(raf);
      now.current.settle = null;
      node.classList.remove('held');
      socket?.classList.remove('near');
      for (const [type, heard] of [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up]]) node.removeEventListener(type, heard);
    };
  }, [start]);
  useEffect(() => { now.current.settle?.(plugged); }, [plugged]);
  return (
    <g ref={group} className={`set-cable${plugged ? '' : ' out'}${busy ? ' busy' : ''}${onPlug ? ' can-plug' : ''}`} data-end={`${jack.y}`}>
      <path data-line="" className="art-grab" /><path data-line="" className="art-cable" strokeWidth="13" /><path data-line="" className="art-wire" strokeWidth="8" />
      <g className="set-plug"><rect x="-8" y="-20" width={PLUG + 20} height="40" className="art-hit" />
        <rect x={PLUG - 2} y="-4" width="12" height="8" rx="3" className="art-disc" /><rect x="0" y="-11" width={PLUG} height="22" rx="5" className="art-disc" /><path d="M22 -11V11" className="art-ring" strokeWidth="4" /></g>
    </g>
  );
}

// Dayjob at the left and every agent at the right, a cable to each. clients: { key, name, on, plugged, busy, loose }:
// plugged is whether its plug is in, loose whether it has a cable at all. onPlug(key, on) is left out where nothing
// can be changed.
export function Cables({ clients, onPlug }) {
  const tall = clients.length > 2 ? 58 : 74;
  const step = clients.length > 2 ? 72 : 116;
  const height = Math.max(240, clients.length * step + 10);
  const middle = height / 2;
  const ends = clients.map((client, i) => ({ ...client, key: client.key || client.name, y: middle + (i - (clients.length - 1) / 2) * step }));
  const wired = ends.filter(end => end.plugged || end.loose);
  const box = (x, y, h, name) => <><rect x={x} y={y - h / 2} width="200" height={h} rx="16" className="art-box" strokeWidth="3" /><text x={x + 100} y={y + 7} textAnchor="middle" className="art-text">{name}</text></>;
  const jack = (x, y) => <><circle cx={x} cy={y} r="17" className="art-steel" /><circle cx={x} cy={y} r="8" className="art-disc" /></>;
  return (
    <svg className="set-cables" viewBox={`0 0 724 ${height}`} aria-hidden="true">
      {box(2, middle, 74, 'Dayjob')}{jack(202, middle)}
      {ends.map(end => <g key={end.key} className="set-jack" data-jack={end.y}>{box(520, end.y, tall, end.name)}{jack(520, end.y)}</g>)}
      {wired.length ? <><rect x="202" y={middle - 11} width={PLUG} height="22" rx="5" className="art-disc" /><path d={`M224 ${middle - 11}V${middle + 11}`} className="art-ring" strokeWidth="4" /></> : null}
      {wired.map(end => <Cable key={end.key} from={{ x: 202 + PLUG, y: middle }} jack={{ x: 520 - PLUG, y: end.y }} plugged={Boolean(end.plugged)} busy={end.busy}
        onPlug={onPlug && end.loose !== false ? on => onPlug(end.key, on) : undefined} />)}
    </svg>
  );
}
