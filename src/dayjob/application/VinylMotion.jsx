import { useEffect, useId, useRef, useState } from 'react';
import { Briefcase } from './Briefcase.jsx';
import { InstrumentBadge } from './InstrumentBadge.jsx';

// hit / sub 是十六分音符谱：重拍与细分各自衰减，所以三档是不同的编制，而非同一动画变速。
const TIERS = [
  { key: 'low', r: 89, angle: 97, bpm: 46, spin: 42, push: 2.5, wave: 0.26, hit: '9000000030000000', sub: '0000300000005000' },
  { key: 'ultra', r: 65, angle: 107.3, bpm: 94, spin: 98, push: 5, wave: 0.48, hit: '9000006080050060', sub: '0050507050505070' },
  { key: 'persistent', r: 40, angle: 118.3, bpm: 80, spin: 156, push: 8, wave: 0.86, hit: '9003604070040656', sub: '3535353535353577' },
];
const BARS = 23;
const TAU = Math.PI * 2;
const UNIT = Array.from({ length: 120 }, (_, i) => {
  const a = (i / 120) * TAU;
  return [Math.cos(a), Math.sin(a), a];
});
const rank = key => Math.max(0, TIERS.findIndex(t => t.key === key));
const tierOf = key => TIERS[rank(key)];
export const isTierInstalled = (s, key) => key === 'low' || Boolean(key === 'ultra' ? s.semantic : s.large);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const mix = (a, b, k) => a + (b - a) * k;
const ease = (a, b, rate, dt) => mix(a, b, 1 - Math.exp(-rate * dt));

function wavePath(radius, amp, lobes, phase) {
  let d = '';
  for (let i = 0; i < UNIT.length; i++) {
    const [x, y, a] = UNIT[i];
    const r = radius + amp * (Math.sin(a * lobes + phase) * 0.68 + Math.sin(a * (lobes - 3) - phase * 1.6) * 0.32);
    d += (i ? 'L' : 'M') + (x * r).toFixed(1) + ' ' + (y * r).toFixed(1);
  }
  return d + 'Z';
}

function createMotor(host, live) {
  const el = {};
  host.querySelectorAll('[data-vm]').forEach(n => { el[n.dataset.vm] = n; });
  const bars = [...host.querySelectorAll('.dj-vm-wave i')];
  const scope = host.closest('.dj-tiers') || host;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const abort = new AbortController();
  const born = live.current.state;
  const e = {
    level: born.active, active: born.active, engaged: false,
    w: TIERS.map(t => (t.key === born.active ? 1 : 0)),
    rip: Array.from({ length: 6 }, () => ({ age: 9, power: 0, dir: 1 })), next: 0,
    pos: 0, step: 0, count: 0, seq: 0, hit: 0, sub: 0, gather: 0, clock: 0,
    spin: 0, omega: 0, kick: 0, glide: 200, orbit: 0,
    pop: 0, popV: 0, charge: 0, hold: null, wind: 0, power: 0.8, struck: -1e4, dir: 1,
    burst: 0, front: 0, halt: 0, load: 0,
    arm: tierOf(born.active).angle, armV: 0, lift: 0, travel: false, land: false, tip: 0,
    knob: (rank(born.selected) - 1) * 40, knobV: 0,
  };
  let raf = 0;
  let last = 0;
  let seen = true;

  const set = (name, attr, value) => el[name].setAttribute(attr, value);
  const fade = (name, v) => set(name, 'opacity', clamp(v).toFixed(3));
  const turn = (name, deg) => set(name, 'transform', `rotate(${deg.toFixed(2)})`);

  // Plays the running tier while its screen is open, a clicked one from the click on.
  const want = () => live.current.preview || live.current.state.active;
  const engaged = () => live.current.playing || Boolean(live.current.preview);
  const idle = () => !engaged() || reduce.matches;
  const ripple = (power, dir, delay) => {
    Object.assign(e.rip[e.next++ % e.rip.length], { age: -delay, power, dir });
  };
  const strike = (power, now) => {
    e.struck = now;
    e.wind = 0;
    e.power = 0.65;
    e.popV += 21 * power;
    e.kick += (e.dir > 0 ? 260 : 120) * power;
    e.hit = Math.min(1.25, power + 0.3);
    e.sub = 1;
    e.burst = power;
    e.front = 0;
    e.pos = 0;
    e.step = 0;
    ripple(power, e.dir, 0);
    ripple(power * 0.62, e.dir, 0.13);
    if (power > 0.72) ripple(power * 0.42, e.dir, 0.27);
    e.dir = 1;
  };

  function advance(now, dt) {
    const { state, preview } = live.current;
    const level = want();
    if (level !== e.level) {
      e.dir = rank(level) > rank(e.level) ? 1 : -1;
      e.level = level;
      if (!e.hold && !e.wind) e.wind = Math.max(now + 130, e.struck + 240);
    }
    const at = rank(level);
    const t = TIERS[at];
    const halt = state.paused ? 1 : 0;
    const load = state.busy && !halt ? 1 : 0;
    const scratch = e.hold?.scratch;
    e.halt = ease(e.halt, halt, 3, dt);
    e.load = ease(e.load, load, 4, dt);
    const aim = e.hold ? (scratch ? 0.3 : 1) : e.wind ? 0.72 : 0;
    e.charge = ease(e.charge, aim, e.hold ? 7 : aim ? 15 : 20, dt);
    if (e.wind && now >= e.wind) strike(e.power, now);
    for (let i = 0; i < 3; i++) e.w[i] = ease(e.w[i], i === at ? 1 : 0, 5, dt);

    // 蓄势时盘面被轻轻反拧，松手后由惯性带回稳定转速。
    const cruise = t.spin * (1 - 0.45 * load) * (1 - halt);
    e.omega = ease(e.omega, scratch ? 0 : mix(cruise, -48, e.charge), e.charge > 0.1 ? 8 : 1.5, dt);
    e.kick *= Math.exp(-2.1 * dt);
    if (scratch) e.hold.flick *= Math.exp(-10 * dt);
    else e.spin = (e.spin + (e.omega + e.kick) * (1 + 0.28 * e.hit) * dt) % 360;

    const flow = (1 - halt) * (1 - 0.85 * e.charge);
    e.clock += dt * (1 - halt);
    e.pos += (dt * t.bpm * flow) / 15;
    while (e.step < Math.floor(e.pos)) {
      e.step++;
      const s = e.step % 16;
      const h = (t.hit[s] / 9) * (1 - 0.7 * load);
      if (h) {
        e.hit = Math.max(e.hit, h);
        e.popV += h * t.push;
        if (h > 0.7) ripple(h * t.wave, 1, 0);
      }
      e.sub = Math.max(e.sub, t.sub[s] / 9);
      if (s % 2 === 0) e.count++;
    }
    e.hit *= Math.exp(-4.6 * dt);
    e.sub *= Math.exp(-8 * dt);
    e.tip *= Math.exp(-3.4 * dt);
    e.burst *= Math.exp(-3 * dt);
    e.front += dt * 1.9;
    const tail = clamp(((e.pos % 16) / 16 - 0.7) / 0.3);
    e.gather = ease(e.gather, Math.max(tail * tail * (3 - 2 * tail), e.charge), 14, dt);
    e.glide = (e.glide + dt * (46 + e.kick * 0.5) * flow) % 360;
    e.seq = ease(e.seq, e.count * 15, 15, dt);
    e.orbit += dt * (26 + e.hit * 34 + e.kick * 0.3) * flow;
    for (const r of e.rip) r.age += dt;

    e.popV += ((-e.charge - e.pop) * 300 - e.popV * 11) * dt;
    e.pop += e.popV * dt;
    const dial = (rank(preview || state.selected) - 1) * 40 - e.charge * 15;
    e.knobV += ((dial - e.knob) * 170 - e.knobV * 13) * dt;
    e.knob += e.knobV * dt;

    // 唱臂只认真正运行的档位：抬起、横移、落针，落针才是启用的重拍。
    const goal = tierOf(state.active).angle;
    if (state.active !== e.active) {
      e.active = state.active;
      e.travel = true;
      e.land = false;
    }
    e.lift = ease(e.lift, e.travel ? 1 : halt ? 0.75 : 0, 12, dt);
    if (!e.travel || e.lift > 0.55) {
      e.armV += ((goal - e.arm) * 88 - e.armV * 11) * dt;
      e.arm += e.armV * dt;
      if (e.travel && Math.abs(goal - e.arm) < 0.35 && Math.abs(e.armV) < 3) {
        e.travel = false;
        e.land = true;
      }
    }
    if (e.land && e.lift < 0.12) {
      e.land = false;
      e.tip = 1;
      if (!e.hold) strike(0.75, now);
    }
  }

  function paint() {
    const { progress } = live.current;
    const [low, ultra, full] = e.w;
    const dim = (1 - 0.62 * e.load) * (1 - 0.82 * e.halt);
    const c = e.charge;
    const pop = clamp(e.pop, -1.4, 1.3);
    if (host.dataset.show !== e.level) host.dataset.show = e.level;
    set('disc', 'transform', `translate(0 ${(2.4 * c).toFixed(2)}) scale(${(1 + (pop < 0 ? 0.045 : 0.02) * pop).toFixed(4)})`);
    set('grip', 'transform', `translate(0 ${(pop > 0 ? -3.4 * pop : -1.8 * pop).toFixed(2)})`);
    set('latch', 'transform', `translate(0 ${(1.8 * pop).toFixed(2)})`);
    turn('record', e.spin);
    turn('sheen', Math.sin(e.clock * 0.7) * 3 + pop * 4);
    fade('sheen', 0.72 + 0.28 * e.hit);

    turn('comet', e.glide);
    fade('comet', low * dim * (0.72 + 0.28 * e.hit));
    fade('halo', low * dim * (0.1 + 0.5 * e.hit));
    set('halo', 'stroke-width', (3 + 6 * e.hit).toFixed(2));

    fade('tickA', 0.2 + dim * (ultra * (0.25 + 0.7 * e.hit) + full * 0.45));
    fade('tickB', 0.2 + dim * (ultra * (0.1 + 0.75 * e.sub) + full * 0.3));
    fade('tickC', 0.2 + dim * full * (0.4 + 0.4 * e.sub));
    turn('railA', -e.seq);
    turn('railB', e.seq * 0.5 + 40);
    fade('railA', ultra * dim * (0.58 + 0.42 * e.hit));
    fade('railB', ultra * dim * (0.25 + 0.7 * e.sub));

    fade('core', full * dim * (0.56 + 0.3 * e.hit + 0.2 * e.gather));
    set('core', 'r', (60 + 13 * e.hit - 15 * e.gather).toFixed(1));
    turn('orbit', -e.orbit);
    fade('orbit', full * dim * (0.4 + 0.45 * e.sub));
    const bar = (e.pos % 16) / 16;
    for (let i = 0; i < 3; i++) {
      fade('wave' + i, full * dim * (0.92 - i * 0.12));
      if (full < 0.01) continue;
      const x = bar - i * 0.055;
      const swell = x > 0 ? Math.exp(-x * 6) * Math.min(1, x * 28) : 0;
      const radius = [37, 63, 87][i] * (1 - e.gather * (0.1 + i * 0.045)) + [4, 7, 6][i] * swell;
      const amp = [2.2, 2.8, 3.2][i] + [2.6, 4, 4.4][i] * (i === 1 ? e.sub : e.hit);
      set('wave' + i, 'd', wavePath(radius, amp, 7 + i * 3, e.clock * [1.5, -1.9, 1.2][i]));
    }

    e.rip.forEach((r, i) => {
      const k = clamp(r.age / 0.95);
      const out = 1 - (1 - k) ** 2.4;
      const on = r.age >= 0 && k < 1;
      fade('rip' + i, on ? Math.min(1, r.power * 1.15) * (1 - k) ** 1.3 : 0);
      if (!on) return;
      set('rip' + i, 'r', (r.dir > 0 ? 25 + 75 * out : 100 - 74 * out).toFixed(1));
      set('rip' + i, 'stroke-width', (1 + 6 * r.power * (1 - k)).toFixed(2));
    });
    fade('coil', c * 0.9);
    set('coil', 'r', (100 - 68 * c).toFixed(1));
    set('coil', 'stroke-width', (1.2 + 2.6 * c).toFixed(2));

    const arm = e.arm + e.hit * 0.25 * (1 - e.lift);
    set('arm', 'transform', `rotate(${arm.toFixed(2)}) scale(${(1 + 0.035 * e.lift).toFixed(4)})`);
    set('shade', 'transform', `translate(${(2 + 5 * e.lift).toFixed(1)} ${(3 + 8 * e.lift).toFixed(1)}) rotate(${arm.toFixed(2)})`);
    set('tip', 'r', (7 + 13 * (1 - e.tip) * Math.min(1, e.tip * 6)).toFixed(1));
    fade('tip', (1 - e.lift) * Math.max(e.tip, 0.55 * e.hit * dim));
    turn('knob', e.knob);

    const beat = e.pos / 4;
    const done = progress == null ? null : clamp(progress / 100);
    for (let i = 0; i < BARS; i++) {
      const u = (i - 11) / 11;
      const lit = done != null && i / (BARS - 1) <= done;
      const quiet = 0.08 + Math.max(0, Math.sin(i * 0.62 - beat * 1.1)) ** 6 * (0.44 + 0.26 * e.hit);
      const pair = 0.13 + Math.sin(i * 0.7 + beat * 1.57) ** 2 * 0.74 * (i % 2 ? 0.25 + 0.75 * e.sub : 0.32 + 0.68 * e.hit);
      const body = 0.5 + 0.3 * Math.sin(i * 0.55 - beat * 2.2) + 0.2 * Math.sin(i * 1.3 + beat * 3.4);
      const tutti = (1 - 0.42 * u * u) * (0.3 + 0.46 * body + 0.32 * e.hit * (1 - Math.abs(u))) * (1 - 0.4 * e.gather);
      let h = low * quiet + ultra * pair + full * tutti;
      const fetch = done == null
        ? 0.12 + 0.5 * Math.max(0, Math.sin(i * 0.42 - e.clock * 4)) ** 4
        : lit ? 0.5 + 0.16 * Math.sin(i * 0.9 - e.clock * 4.5) : 0.1;
      h = mix(mix(h, fetch, e.load), lit ? 0.36 : 0.1, e.halt);
      h = h * (1 - 0.62 * c) + c * 0.8 * Math.exp(-u * u * 16);
      h += e.burst * 0.65 * Math.exp(-((Math.abs(u) - e.front) ** 2) * 26);
      bars[i].style.transform = `scaleY(${clamp(h, 0.07, 1.12).toFixed(3)})`;
    }
  }

  function still() {
    const { state, preview } = live.current;
    const c = e.hold ? 0.8 : 0;
    e.level = want();
    e.w = TIERS.map(t => (t.key === e.level ? 1 : 0));
    Object.assign(e, {
      active: state.active, arm: tierOf(state.active).angle, armV: 0, lift: state.paused ? 0.75 : 0,
      travel: false, land: false, wind: 0, halt: state.paused ? 1 : 0, load: state.busy && !state.paused ? 1 : 0,
      knob: (rank(preview || state.selected) - 1) * 40, knobV: 0, pos: 2.2, step: 2, hit: 0.55, sub: 0.6,
      gather: c, charge: c, pop: -c, popV: 0, kick: 0, burst: 0, tip: 0, spin: 24, glide: 205, clock: 0.6,
    });
    for (const r of e.rip) r.age = 9;
    paint();
  }
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = clamp((now - last) / 1000, 0, 0.04);
    last = now;
    advance(now, dt);
    paint();
  }
  function refresh() {
    cancelAnimationFrame(raf);
    if (idle()) still();
    else if (seen && !document.hidden) {
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }
  }
  let down = null;
  function releaseDisc(ok) {
    const hold = e.hold;
    if (!hold) return;
    e.hold = null;
    if (ok) {
      const now = performance.now();
      e.power = hold.scratch ? 0.5 : 0.72 + 0.53 * clamp((now - hold.at) / 800);
      e.wind = Math.max(now, hold.at + 115);
      if (hold.scratch) e.kick = clamp(hold.flick, -700, 700);
    }
  }
  const buttonOf = ev => ev.target?.closest?.('.dj-levels button[data-tier]:not(:disabled)');
  const bearing = (ev, h) => (Math.atan2(ev.clientY - h.y, ev.clientX - h.x) * 360) / TAU;
  const listen = (target, type, fn) => target.addEventListener(type, fn, { passive: true, signal: abort.signal });

  // A press records timing only. Only an actual click can trigger a strike.
  listen(scope, 'pointerdown', ev => {
    if (ev.button !== 0 || !ev.isPrimary || e.hold) return;
    const node = buttonOf(ev);
    down = node ? { node, at: performance.now() } : null;
    if (idle() || ev.target !== el.touch) return;
    const box = el.touch.getBoundingClientRect();
    const hold = { id: ev.pointerId, x: box.left + box.width / 2, y: box.top + box.height / 2, time: ev.timeStamp };
    e.hold = { at: performance.now(), flick: 0, drag: 0, ...hold, deg: bearing(ev, hold) };
    e.wind = 0;
  });
  listen(scope, 'click', ev => {
    const node = buttonOf(ev);
    if (!node || reduce.matches) return;
    const now = performance.now();
    const held = ev.detail && node === down?.node ? now - down.at : 0;
    down = null;
    e.power = 0.72 + 0.53 * clamp(held / 800);
    e.wind = now + 115;
  });
  listen(window, 'pointermove', ev => {
    const h = e.hold;
    if (!h || ev.pointerId !== h.id || idle()) return;
    const deg = bearing(ev, h);
    const d = ((deg - h.deg + 540) % 360) - 180;
    h.deg = deg;
    h.drag += Math.abs(d);
    if (h.drag > 6) h.scratch = true;
    if (!h.scratch) return;
    h.flick = mix(h.flick, (d * 1000) / Math.max(8, ev.timeStamp - h.time), 0.5);
    h.time = ev.timeStamp;
    e.spin += d;
    e.sub = 1;
    e.hit = Math.max(e.hit, clamp(Math.abs(d) / 12, 0, 0.8));
  });
  listen(window, 'pointerup', ev => {
    if (ev.pointerId === e.hold?.id) releaseDisc(true);
    if (down && buttonOf(ev) !== down.node) down = null;
  });
  const cancel = () => { down = null; releaseDisc(false); };
  listen(window, 'pointercancel', cancel);
  listen(window, 'blur', cancel);
  listen(document, 'visibilitychange', () => {
    if (document.hidden) cancel();
    refresh();
  });
  listen(reduce, 'change', refresh);
  const watch = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver(items => {
        const now = items[items.length - 1].isIntersecting;
        if (now === seen) return;
        seen = now;
        refresh();
      })
    : null;
  watch?.observe(host);
  refresh();

  return {
    sync() {
      const changed = engaged() !== e.engaged;
      e.engaged = engaged();
      if (changed || idle()) refresh();
    },
    stop() {
      cancelAnimationFrame(raf);
      abort.abort();
      watch?.disconnect();
    },
  };
}

export function VinylMotion({ state, preview, progress, cue = null, playing = false }) {
  const uid = 'vm' + useId().replace(/[^\w-]/g, '');
  const host = useRef(null);
  const motor = useRef(null);
  const live = useRef({ state, preview, progress, playing });
  const [start] = useState(() => ({ angle: tierOf(state.active).angle, knob: (rank(state.selected) - 1) * 40 }));

  useEffect(() => {
    live.current = { state, preview, progress, playing };
    motor.current?.sync();
  }, [state, preview, progress, playing]);
  useEffect(() => {
    const m = createMotor(host.current, live);
    motor.current = m;
    return () => {
      m.stop();
      motor.current = null;
    };
  }, []);

  const visibleTier = preview || state.active;
  const detail = preview || state.selected;
  const depth = rank(detail);
  const mark = tierOf(state.selected).r + 5;
  const track = state.stage === 'embedding' ? 'ultra'
    : state.stage === 'model' ? 'persistent'
      : !state.stage && state.paused && state.selected === 'persistent' && !state.semantic ? 'ultra'
        : state.paused && !isTierInstalled(state, state.selected) ? state.selected : '';
  const done = clamp(Number(progress) || 0, 0, 100);
  const mode = state.paused ? 'paused' : state.busy ? 'loading' : preview && preview !== state.active ? 'preview' : 'running';
  const ticks = (r, name, from, step, width) => (
    <g data-vm={name} opacity=".2" stroke="var(--dj-spark)" strokeWidth={width} strokeLinecap="round">
      {Array.from({ length: 24 / step }, (_, k) => {
        const n = from + k * step;
        return <path key={n} transform={`rotate(${n * 15})`} d={`M0 -${r - 4}v${2 + ((n * 7) % 6)}`} />;
      })}
    </g>
  );

  return (
    <div ref={host} className="dj-art dj-vm" data-mode={mode} data-case={visibleTier} data-engaged={playing || Boolean(preview)}>
      <svg viewBox="0 -8 320 310" aria-hidden="true" className="dj-vm-deck">
        <defs>
          <linearGradient id={uid + 'sky'} x2="0" y2="1">
            <stop stopColor="var(--deck-top)" />
            <stop offset="1" stopColor="var(--deck-bottom)" />
          </linearGradient>
          <linearGradient id={uid + 'shine'} x2=".7" y2="1">
            <stop stopColor="var(--dj-spark)" stopOpacity=".38" />
            <stop offset=".42" stopColor="var(--dj-spark)" stopOpacity="0" />
            <stop offset=".88" stopColor="var(--dj-spark)" stopOpacity=".32" />
          </linearGradient>
          <radialGradient id={uid + 'vinyl'}>
            <stop stopColor="var(--vinyl-mid)" />
            <stop offset=".76" stopColor="var(--vinyl-rim)" />
            <stop offset="1" stopColor="var(--vinyl-mid)" />
          </radialGradient>
          <radialGradient id={uid + 'core'}>
            <stop offset=".3" stopColor="var(--good)" />
            <stop offset=".62" stopColor="var(--good)" stopOpacity=".42" />
            <stop offset="1" stopColor="var(--good)" stopOpacity="0" />
          </radialGradient>
        </defs>
        <Briefcase level={rank(visibleTier)} cue={cue?.id ? { id: cue.id, previous: rank(cue.previous), level: rank(cue.tier) } : null}>
          <rect x="15" y="45" width="274" height="238" rx="28" fill="var(--green)" opacity=".88" />
          <rect x="15" y="40" width="274" height="233" rx="28" fill={`url(#${uid}sky)`} stroke="var(--green)" strokeWidth="2.2" />
          <g data-vm="latch" fill="var(--good)" stroke="var(--vinyl-rim)" strokeWidth="1.4">
            {[41, 236].map(x => (
              <g key={x}>
                <rect x={x} y="262" width="27" height="18" rx="4" />
                <path d={`M${x + 7} 271h13`} />
              </g>
            ))}
          </g>
          <path d="M117 259h70" stroke="var(--green)" strokeWidth="3" strokeLinecap="round" />
          <circle cx="142" cy="150" r="106" fill="var(--green)" opacity=".45" />

          <g transform="translate(142 145)" fill="none">
            <g data-vm="disc">
              <circle r="105" fill={`url(#${uid}vinyl)`} stroke="var(--vinyl-rim)" strokeWidth="2" />
              <g data-vm="record">
                {Array.from({ length: 26 }, (_, i) => (
                  <circle key={i} r={26 + 3 * i} stroke="var(--dj-spark)" strokeOpacity={i % 3 ? 0.09 : 0.19} strokeWidth=".7" />
                ))}
                <circle r="100.5" pathLength="72" strokeDasharray=".5 1.5" stroke="var(--dj-spark)" strokeOpacity=".5" strokeWidth="2" />
                {[[96, '9 41'], [79, '21 79'], [74, '12 88'], [53, '17 83']].map(([r, dash]) => (
                  <circle key={r} r={r} pathLength="100" strokeDasharray={dash} stroke="var(--dj-spark)" strokeOpacity=".34" strokeWidth="1.6" strokeLinecap="round" />
                ))}
                {TIERS.map(({ key, r }, i) => (
                  <g key={key} className="dj-vm-groove" style={{ opacity: isTierInstalled(state, key) || key === detail ? 1 : 0.42 }}>
                    <circle
                      r={r}
                      stroke={i === 2 ? 'var(--good)' : 'var(--dj-spark)'}
                      strokeWidth={isTierInstalled(state, key) ? 2.8 : 1.2}
                      strokeDasharray={['none', '1.5 5', '8 3 1 3'][i]}
                      strokeLinecap="round"
                    />
                    {i === 1 && ticks(r, 'tickA', 0, 2, 2)}
                    {i === 1 && ticks(r, 'tickB', 1, 2, 1.5)}
                    {i === 2 && ticks(r, 'tickC', 0, 1, 2)}
                  </g>
                ))}
              </g>

              <circle data-vm="halo" r="89" opacity="0" stroke="var(--dj-spark)" strokeWidth="3" />
              <g data-vm="comet" opacity="0" strokeLinecap="round">
                <circle r="89" pathLength="100" strokeDasharray="17 83" stroke="var(--good)" strokeOpacity=".5" strokeWidth="4" />
                <circle r="89" pathLength="100" strokeDasharray="4 96" strokeDashoffset="-13" stroke="var(--dj-spark)" strokeWidth="5" />
              </g>
              <circle data-vm="railA" r="65" pathLength="96" opacity="0" strokeDasharray="13 11" stroke="var(--good)" strokeWidth="4.4" strokeLinecap="round" />
              <circle data-vm="railB" r="78" pathLength="96" opacity="0" strokeDasharray="5 3 2 22" stroke="var(--dj-spark)" strokeWidth="3" strokeLinecap="round" />
              <circle data-vm="core" r="60" opacity="0" fill={`url(#${uid}core)`} />
              <g data-vm="orbit" opacity="0" strokeLinecap="round">
                <circle r="98" pathLength="100" strokeDasharray="15 5 2 28" stroke="var(--good)" strokeWidth="2.6" />
                <circle r="51" pathLength="100" strokeDasharray="9 4 1 11" stroke="var(--dj-spark)" strokeWidth="1.8" />
              </g>
              <path data-vm="wave2" opacity="0" stroke="var(--good)" strokeWidth="2.2" strokeLinejoin="round" />
              <path data-vm="wave1" opacity="0" stroke="var(--dj-spark)" strokeWidth="2" strokeLinejoin="round" />
              <path data-vm="wave0" opacity="0" stroke="var(--good)" strokeWidth="3.2" strokeLinejoin="round" />
              {Array.from({ length: 6 }, (_, i) => (
                <circle key={i} data-vm={'rip' + i} r="25" opacity="0" stroke={i % 2 ? 'var(--dj-spark)' : 'var(--good)'} />
              ))}
              <circle data-vm="coil" r="100" opacity="0" stroke="var(--good)" />

              <InstrumentBadge level={rank(visibleTier)} />
              <g data-vm="sheen">
                <path fill={`url(#${uid}shine)`} d="M0 0L-96-37a103 103 0 0 1 48-54ZM0 0L96 37a103 103 0 0 1-48 54Z" />
              </g>

              <circle className="dj-vm-mark" r={mark} stroke="var(--good)" strokeWidth="2.2" />
              <circle cx={-mark * 0.707} cy={mark * 0.707} r="3.6" fill="var(--good)" stroke="var(--vinyl-rim)" strokeWidth="1.4" />
              {preview && preview !== state.selected && (
                <circle r={tierOf(preview).r + 5} stroke="var(--dj-spark)" strokeDasharray="4 6" strokeWidth="2.2" />
              )}
              {track && progress != null && (
                <g className="dj-vm-cut">
                  <circle r={tierOf(track).r} stroke="var(--vinyl-rim)" strokeWidth="9" opacity=".82" />
                  <circle
                    className="dj-vm-arc"
                    transform="rotate(-90)"
                    r={tierOf(track).r}
                    pathLength="100"
                    stroke="var(--good)"
                    strokeWidth="5"
                    strokeLinecap="round"
                    strokeDasharray={`${done} 100`}
                  />
                  <g className="dj-vm-head" style={{ transform: `rotate(${done * 3.6}deg)` }}>
                    <circle cy={-tierOf(track).r} r="5" fill="var(--dj-spark)" stroke="var(--vinyl-rim)" strokeWidth="1.5" />
                  </g>
                </g>
              )}
              <circle data-vm="touch" className="dj-vm-touch" r="104" fill="transparent" />
            </g>
          </g>

          <g transform="translate(252 44)" className="dj-vm-pass">
            <g data-vm="shade" transform={`translate(2 3) rotate(${start.angle})`} opacity=".3">
              <path d="M0 0H95L131 10" stroke="var(--vinyl-rim)" strokeWidth="11" strokeLinecap="round" fill="none" />
            </g>
            <g data-vm="arm" transform={`rotate(${start.angle})`}>
              <circle data-vm="tip" cx="131.7" cy="9.9" r="7" opacity="0" fill="none" stroke="var(--good)" strokeWidth="2.6" />
              <path d="M0 0H95L131 10" stroke="var(--vinyl-rim)" strokeWidth="10" strokeLinecap="round" fill="none" />
              <path d="M0 0H95L131 10" stroke="var(--dj-spark)" strokeWidth="6" strokeLinecap="round" fill="none" />
              <g transform="translate(125 8) rotate(16)">
                <rect x="-9" y="-7" width="24" height="14" rx="4" fill="var(--good)" stroke="var(--vinyl-rim)" strokeWidth="2" />
                <circle cx="7" r="2" fill="var(--vinyl-rim)" />
              </g>
            </g>
            <circle r="16" fill="var(--vinyl-rim)" />
            <circle r="10" stroke="var(--dj-spark)" strokeWidth="1.5" fill="none" />
            <circle r="5" fill="var(--good)" />
          </g>
          <g transform="translate(257 212)" className="dj-vm-pass">
            <circle r="15" fill="var(--vinyl-mid)" />
            <g data-vm="knob" transform={`rotate(${start.knob})`}>
              <path d="M0-5v-7" stroke="var(--good)" strokeWidth="3" strokeLinecap="round" />
            </g>
            {[0, 1, 2].map(n => (
              <circle
                key={n}
                className="dj-vm-pip"
                cx={(n - 1) * 10}
                cy="27"
                r="3"
                fill={n <= depth ? 'var(--good)' : 'var(--green)'}
                stroke="var(--vinyl-rim)"
                strokeWidth="1"
              />
            ))}
          </g>
        </Briefcase>
      </svg>
      <div className="dj-vm-wave" aria-hidden="true">
        {Array.from({ length: BARS }, (_, i) => <i key={i} />)}
      </div>
    </div>
  );
}
