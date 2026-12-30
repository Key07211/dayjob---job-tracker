import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useDirty } from '../settings-draft.js';

// Settings take effect as they are changed; there is no Save button. A switch, a choice or a slider is saved a
// moment after it is let go. What is typed is saved when the user is done with it (Enter, or leaving the box), so
// that a number halfway through being typed never counts: 90 must not pass through 9.

// Says "Saved" once, at the top of the page (SettingsView.jsx).
export const SavedContext = createContext(() => {});
export const useFlashSaved = () => useContext(SavedContext);

const TYPED = 'input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea';
const PAUSE = 350;
export const isTyping = (node, within) => Boolean(node && within?.contains(node) && node.matches(TYPED));

// dirty, stamp: whether the draft differs from what is stored, and the draft as text; valid: whether it may be saved
// at all; save: sends it, and answers false (or throws) when it did not go through. The draft that failed is not
// sent again until it changes. -> props for the element around the controls.
export function useAutoSave({ dirty, stamp, valid = true, save }) {
  const box = useRef(null);
  const latest = useRef(null);
  latest.current = { dirty, stamp, valid, save };
  const work = useRef({ timer: 0, busy: false, down: false, failed: null }).current;
  const [round, setRound] = useState(0);
  const [held, setHeld] = useState(false);
  const flash = useFlashSaved();

  const commit = useCallback(async () => {
    clearTimeout(work.timer);
    const now = latest.current;
    if (work.busy || !now.dirty || !now.valid || now.stamp === work.failed) return;
    work.busy = true;
    let done = false;
    try { done = await now.save() !== false; } catch { /* the form says why */ }
    work.busy = false;
    work.failed = done ? null : now.stamp;
    if (done) flash();
    setRound(count => count + 1); // What was changed meanwhile goes next.
  }, [work, flash]);

  useEffect(() => {
    if (!dirty) { work.failed = null; setHeld(false); return undefined; }
    const wait = !valid || stamp === work.failed || isTyping(document.activeElement, box.current);
    setHeld(wait);
    if (wait || work.busy || work.down) return undefined;
    work.timer = setTimeout(commit, PAUSE);
    return () => clearTimeout(work.timer);
  }, [dirty, stamp, valid, round, commit, work]);

  useEffect(() => {
    const up = () => { if (!work.down) return; work.down = false; setRound(count => count + 1); };
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      // Leaving Settings within the pause must not lose the change.
      const now = latest.current;
      if (now.dirty && now.valid && !work.busy && now.stamp !== work.failed) void Promise.resolve(now.save()).catch(() => {});
    };
  }, [work]);

  // The menu's dot: only for what waits for the user (a box still being typed in, a value that cannot be saved).
  useDirty(held);
  return {
    ref: box,
    onPointerDown: () => { work.down = true; },
    onBlur: event => { if (isTyping(event.target, box.current)) void commit(); },
    onKeyDown: event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && isTyping(event.target, box.current)) { event.preventDefault(); void commit(); } },
  };
}
