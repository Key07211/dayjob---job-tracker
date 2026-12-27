import { useEffect, useRef, useState } from 'react';
import { imageQueue } from '../requests/image-queue.js';

const enqueue = imageQueue();
export function RemoteImage(props) {
  return <ImageTask key={props.src} {...props} />;
}
function ImageTask({ src, priority = false, fallback, lazy }) {
  const image = useRef(null);
  const [state, setState] = useState('waiting');
  useEffect(() => {
    const node = image.current;
    let visible = !window.IntersectionObserver, started = false, cancel, timer;
    function update() {
      if (started) return;
      if (!visible || document.hidden) { cancel?.(); cancel = null; return; }
      if (cancel) return;
      const start = release => {
        started = true;
        const finish = success => {
          clearTimeout(timer);
          node.onload = node.onerror = null;
          if (!success) node.removeAttribute('src');
          setState(success ? 'ready' : 'error');
          release();
        };
        node.onload = () => finish(true);
        node.onerror = () => finish(false);
        timer = setTimeout(() => finish(false), 20000);
        node.src = src;
      };
      try { cancel = import.meta.env.VITE_DAYJOB_IMAGES === 'off' ? start(() => {}) : enqueue(src, +priority, start); }
      catch { setState('error'); }
    }
    const observer = window.IntersectionObserver && new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    });
    observer?.observe(node);
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', update);
      clearTimeout(timer);
      node.onload = node.onerror = null;
      node.removeAttribute('src');
      cancel?.();
    };
  }, [src]);
  return state === 'error' ? fallback : <img ref={image} alt="" loading={lazy ? 'lazy' : undefined}
    referrerPolicy="no-referrer" style={state === 'ready' ? undefined : { visibility: 'hidden' }} />;
}
