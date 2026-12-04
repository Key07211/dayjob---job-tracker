import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronUp } from 'lucide-react';
import { useI18n } from '../i18n.jsx';
import { leave } from './groove/fx.js';
import { useGuide } from './guide/store.js';
import { FOLD_REMEMBERS } from './fold-rules.js';

// A long section folded behind its heading (求职信, 成绩单, 申请资料, 助手的记忆). The heading stays an h2; across
// it runs one button (name, a summary of counts, a chevron) that opens and folds the box. While folded the body is
// not in the page at all, so nothing in it takes focus or is read aloud.
//
// title: the name (with its icon); summary: [zh, en], counts only; beside: what sits next to the button in the
// heading (the guide's ?); headProps: attributes for the h2 (id, data-guide); tip: the section's <Tip>, which becomes
// the head button's tooltip as it was the heading's, folded or not.
// want: something points into the box (openItem): it opens and the page brings it into view.
// guide: the Settings guide's group in the box: it opens while that guide is up.
// hold: [zh, en] while folding would hide or lose something (unsaved changes, work under way, an error): pressing
// the head then leaves it open and says why.
const remembered = new Map();

export function Fold({ name, title, summary, tip = null, beside = null, headProps = {}, want = false, guide = null, hold = null, children }) {
  const { t } = useI18n();
  const bodyId = useId();
  const head = useRef(null);
  const body = useRef(null);
  const guideOn = useGuide();
  const [open, setOpen] = useState(() => (FOLD_REMEMBERS && remembered.get(name)) || want);
  const [turn, setTurn] = useState(null);         // 'unfold' for one render after opening by hand
  const [why, setWhy] = useState(false);          // pressed while held: the head says why it stays open
  // The Settings guide names what is inside: it is on show for as long as that guide is up (in the same render
  // the guide comes in, so that the guide finds it open when it measures).
  const showing = Boolean(guide && guideOn.on && guideOn.tour === 'settings');

  const set = value => { setOpen(value); if (FOLD_REMEMBERS) remembered.set(name, value); };
  // Pointed into: open, then bring the box up once it has opened.
  useEffect(() => {
    if (!want) return;
    set(true);
    requestAnimationFrame(() => head.current?.closest('h2')?.scrollIntoView({ block: 'start' }));
  }, [want]);
  useEffect(() => { if (!hold) setWhy(false); }, [hold]);
  useLayoutEffect(() => {
    if (turn !== 'unfold' || !body.current) return;
    body.current.classList.add('unfold');
    const node = body.current;
    const timer = setTimeout(() => { node.classList.remove('unfold'); setTurn(null); }, 450);
    return () => clearTimeout(timer);
  }, [turn]);

  const shown = open || showing;
  const toggle = () => {
    if (!shown) { setWhy(false); setTurn('unfold'); set(true); return; }
    if (hold) { setWhy(true); return; }
    if (showing) return;
    const node = body.current;
    if (node) leave(node, 'fold', () => set(false)); else set(false);
  };
  const said = shown && why && hold ? hold : shown ? null : summary;
  return (
    <>
      <h2 className={`fold-head${shown ? ' open' : ''}`} {...headProps}>
        <button type="button" ref={head} className="fold-toggle" data-fx="press" aria-expanded={shown} aria-controls={bodyId} onClick={toggle}>
          <span className="fold-title">{title}</span>
          {said ? <span className={`fold-summary${why && shown ? ' held' : ''}`}>{t(...said)}</span> : null}
          <ChevronUp size={16} className={`chevron fold-chev${shown ? '' : ' down'}`} aria-hidden="true" />
        </button>
        {tip}
        {beside}
      </h2>
      {shown ? <div id={bodyId} ref={body} className="fold-body">{children}</div> : null}
    </>
  );
}
