// Shared UI pieces: language flags, animated art canvases, menu navigation.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import type { Lang } from '../game/types';
import { t } from '../i18n';

export function FlagGB() {
  return (
    <svg viewBox="0 0 60 30" aria-hidden="true">
      <clipPath id="gbc">
        <path d="M0,0 v30 h60 v-30 z" />
      </clipPath>
      <clipPath id="gbt">
        <path d="M30,15 h30 v15 z v15 h-30 z h-30 v-15 z v-15 h30 z" />
      </clipPath>
      <g clip-path="url(#gbc)">
        <path d="M0,0 v30 h60 v-30 z" fill="#012169" />
        <path d="M0,0 L60,30 M60,0 L0,30" stroke="#fff" stroke-width="6" />
        <path d="M0,0 L60,30 M60,0 L0,30" clip-path="url(#gbt)" stroke="#C8102E" stroke-width="4" />
        <path d="M30,0 v30 M0,15 h60" stroke="#fff" stroke-width="10" />
        <path d="M30,0 v30 M0,15 h60" stroke="#C8102E" stroke-width="6" />
      </g>
    </svg>
  );
}

export function FlagSE() {
  return (
    <svg viewBox="0 0 16 10" aria-hidden="true">
      <rect width="16" height="10" fill="#006AA7" />
      <rect x="5" width="2" height="10" fill="#FECC00" />
      <rect y="4" width="16" height="2" fill="#FECC00" />
    </svg>
  );
}

export function LangFlags({ lang, onLang }: { lang: Lang; onLang: (l: Lang) => void }) {
  return (
    <>
      <button class={`flag ${lang === 'en' ? 'on' : ''}`} title="English" aria-label="English" aria-pressed={lang === 'en'} onClick={() => onLang('en')}>
        <FlagGB />
      </button>
      <button class={`flag ${lang === 'sv' ? 'on' : ''}`} title="Svenska" aria-label="Svenska" aria-pressed={lang === 'sv'} onClick={() => onLang('sv')}>
        <FlagSE />
      </button>
    </>
  );
}

/** A canvas that redraws every animation frame with draw(ctx, w, h, time). */
export function ArtCanvas({ draw, class: cls = 'art-canvas', maxDpr = 2 }: { draw: (ctx: CanvasRenderingContext2D, w: number, h: number, t: number) => void; class?: string; maxDpr?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  useEffect(() => {
    const c = ref.current!;
    const ctx = c.getContext('2d')!;
    let raf = 0;
    const t0 = performance.now();
    let w = 0;
    let h = 0;
    let dpr = 1;
    const fit = () => {
      const r = c.getBoundingClientRect();
      dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
      w = Math.max(1, r.width);
      h = Math.max(1, r.height);
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(c);
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      try {
        drawRef.current(ctx, w, h, (now - t0) / 1000);
      } catch (e) {
        console.error(e);
        cancelAnimationFrame(raf);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [maxDpr]);
  return <canvas ref={ref} class={cls} />;
}

/** Arrow-key / gamepad focus navigation inside a container. */
export function useMenuNav(ref: { current: HTMLElement | null }, onBack?: () => void) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const items = () => Array.from(el.querySelectorAll<HTMLElement>('button:not([disabled]), input, select, [tabindex="0"]')).filter((x) => x.offsetParent !== null);
    const move = (dir: number) => {
      const list = items();
      if (!list.length) return;
      const i = list.indexOf(document.activeElement as HTMLElement);
      const next = list[(i + dir + list.length) % list.length];
      next.focus();
    };
    const key = (e: KeyboardEvent) => {
      const tgt = e.target as HTMLElement;
      const typing = tgt.tagName === 'INPUT' && (tgt as HTMLInputElement).type === 'text';
      if (e.code === 'ArrowDown' || (e.code === 'ArrowRight' && !typing && tgt.tagName !== 'INPUT')) {
        move(1);
        e.preventDefault();
      } else if (e.code === 'ArrowUp' || (e.code === 'ArrowLeft' && !typing && tgt.tagName !== 'INPUT')) {
        move(-1);
        e.preventDefault();
      } else if (e.code === 'Escape' && onBack) {
        onBack();
        e.preventDefault();
        e.stopPropagation();
      }
    };
    el.addEventListener('keydown', key);
    // focus the first item so keyboard / gamepad users can start right away
    const first = items()[0];
    if (first && !el.contains(document.activeElement)) first.focus({ preventScroll: true });
    // gamepad navigation
    let raf = 0;
    let prev: boolean[] = [];
    let axisPrev = 0;
    const poll = () => {
      raf = requestAnimationFrame(poll);
      const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
      const now: boolean[] = [];
      let ay = 0;
      for (const gp of pads) {
        if (!gp) continue;
        gp.buttons.forEach((b, i) => (now[i] = now[i] || b.pressed));
        if (Math.abs(gp.axes[1] ?? 0) > 0.6) ay = Math.sign(gp.axes[1]);
        if (Math.abs(gp.axes[0] ?? 0) > 0.6) ay = Math.sign(gp.axes[0]);
      }
      const edge = (i: number) => now[i] && !prev[i];
      if (edge(13) || edge(15) || (ay > 0 && axisPrev <= 0)) move(1);
      if (edge(12) || edge(14) || (ay < 0 && axisPrev >= 0)) move(-1);
      if (edge(0)) (document.activeElement as HTMLElement | null)?.click();
      if (edge(1) && onBack) onBack();
      prev = now;
      axisPrev = ay;
    };
    raf = requestAnimationFrame(poll);
    return () => {
      el.removeEventListener('keydown', key);
      cancelAnimationFrame(raf);
    };
  }, [ref, onBack]);
}

export function Panel({ title, children, onClose, narrow }: { title: string; children: ComponentChildren; onClose?: () => void; narrow?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useMenuNav(ref, onClose);
  return (
    <div class="screen" onPointerDown={(e) => e.stopPropagation()}>
      <div class={`panel ${narrow ? 'narrow' : ''}`} ref={ref} role="dialog" aria-label={title}>
        <h2>{title}</h2>
        {onClose && (
          <button class="btn icon ghost close-x" aria-label={t('menu.back')} onClick={onClose}>
            ✕
          </button>
        )}
        {children}
      </div>
    </div>
  );
}
