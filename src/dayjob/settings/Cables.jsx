import { useEffect, useMemo, useRef } from 'react';
import { hang, jointAt, pathOf, rope, swing } from './rope.js';

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const PLUG = 36;

// A cable that can be pulled. It moves only while it is held or still swinging.
function Cable({ from, to }) {
  const start = useMemo(() => hang(rope(from, to)), [from.x, from.y, to.x, to.y]);
  const group = useRef(null);
  useEffect(() => {
    const node = group.current;
    const svg = node.ownerSVGElement;
    const line = { ...start, at: start.at.map(p => ({ ...p })) };
    let hold = null;
    let raf = 0;
    let last = 0;
    const paint = d => node.querySelectorAll('path').forEach(path => path.setAttribute('d', d));
    const frame = now => {
      const more = swing(line, (now - last) / 1000, hold);
      last = now;
      paint(pathOf(line));
      raf = more ? requestAnimationFrame(frame) : 0;
    };
    const go = () => { line.rest = 0; if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } };
    const spot = event => {
      const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM().inverse());
      const { width, height } = svg.viewBox.baseVal;
      return { x: Math.min(width - 12, Math.max(12, x)), y: Math.min(height - 12, Math.max(12, y)) };
    };
    const down = event => {
      if (event.button !== 0 || hold) return;
      event.preventDefault();
      node.setPointerCapture(event.pointerId);
      const at = spot(event);
      hold = { id: event.pointerId, joint: jointAt(line, at.x, at.y), ...at };
      node.classList.add('held');
      go();
    };
    const move = event => { if (hold?.id === event.pointerId) Object.assign(hold, spot(event)); };
    const up = event => {
      if (hold?.id !== event.pointerId) return;
      hold = null;
      node.classList.remove('held');
      if (!calm()) return go();
      cancelAnimationFrame(raf);
      raf = 0;
      line.at = start.at.map(p => ({ ...p }));
      paint(pathOf(line));
    };
    node.addEventListener('pointerdown', down);
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', up);
    // Just plugged in: it drops into place.
    if (!calm()) {
      line.at.forEach((p, i) => { p.y -= 34 * Math.sin(Math.PI * i / (line.at.length - 1)); p.py = p.y; });
      go();
    }
    return () => {
      cancelAnimationFrame(raf);
      node.classList.remove('held');
      paint(pathOf(start));
      for (const [type, heard] of [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up]]) node.removeEventListener(type, heard);
    };
  }, [start]);
  const d = pathOf(start);
  return <g ref={group} className="set-cable"><path d={d} className="art-grab" /><path d={d} className="art-cable" strokeWidth="13" /><path d={d} className="art-wire" strokeWidth="8" /></g>;
}

// Dayjob at the left and every agent at the right, a cable to each one that is connected.
export function Cables({ clients }) {
  const tall = clients.length > 2 ? 58 : 74;
  const step = clients.length > 2 ? 72 : 116;
  const height = Math.max(240, clients.length * step + 10);
  const middle = height / 2;
  const ends = clients.map(({ key, name, on }, i) => ({ key: key || name, name, on, y: middle + (i - (clients.length - 1) / 2) * step }));
  const box = (x, y, h, name) => <><rect x={x} y={y - h / 2} width="200" height={h} rx="16" className="art-box" strokeWidth="3" /><text x={x + 100} y={y + 7} textAnchor="middle" className="art-text">{name}</text></>;
  const jack = (x, y) => <><circle cx={x} cy={y} r="17" className="art-steel" /><circle cx={x} cy={y} r="8" className="art-disc" /></>;
  const plug = (x, y) => <><rect x={x} y={y - 11} width={PLUG} height="22" rx="5" className="art-disc" /><path d={`M${x + 22} ${y - 11}V${y + 11}`} className="art-ring" strokeWidth="4" /></>;
  return (
    <svg className="set-cables" viewBox={`0 0 724 ${height}`} aria-hidden="true">
      {box(2, middle, 74, 'Dayjob')}{jack(202, middle)}
      {ends.map(end => <g key={end.key}>{box(520, end.y, tall, end.name)}{jack(520, end.y)}</g>)}
      {ends.map(end => (end.on ? <Cable key={end.key} from={{ x: 202 + PLUG, y: middle }} to={{ x: 520 - PLUG, y: end.y }} /> : null))}
      {ends.some(end => end.on) ? plug(202, middle) : null}
      {ends.map(end => (end.on ? <g key={end.key}>{plug(520 - PLUG, end.y)}</g> : null))}
    </svg>
  );
}
