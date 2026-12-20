// Keyboard, mouse, touch and gamepad input, merged into one InputState.
import { isSyntheticEscape } from '../net/arcade';
import type { InputState } from './engine';
import type { Action, Settings } from './settings';
import { actionForCode } from './settings';

export type ActionHandler = (a: Action, e?: KeyboardEvent) => void;

export class InputManager {
  private held = new Set<Action>();
  private actionQueued = false;
  pointerX: number | null = null;
  private touchStartX = 0;
  private touchPaddleX = 0;
  private pointerActive = false;
  private padPrev: boolean[] = [];
  private padAxis = 0;
  /** last time any input happened (for the demo idle timer) */
  lastActivity = performance.now();
  enabled = true;

  constructor(
    private settings: () => Settings,
    private onAction: ActionHandler,
    private toField: (clientX: number) => number,
    private paddleX: () => number,
  ) {
    window.addEventListener('keydown', this.keydown);
    window.addEventListener('keyup', this.keyup);
    window.addEventListener('blur', this.blur);
  }

  attachSurface(el: HTMLElement) {
    el.addEventListener('pointerdown', this.pdown);
    el.addEventListener('pointermove', this.pmove);
    el.addEventListener('pointerup', this.pup);
    el.addEventListener('pointercancel', this.pup);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  destroy() {
    window.removeEventListener('keydown', this.keydown);
    window.removeEventListener('keyup', this.keyup);
    window.removeEventListener('blur', this.blur);
  }

  private activity() {
    this.lastActivity = performance.now();
  }

  private keydown = (e: KeyboardEvent) => {
    if (isSyntheticEscape() && e.code === 'Escape') return;
    this.activity();
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    const a = actionForCode(this.settings(), e.code);
    if (!a) return;
    if (a === 'left' || a === 'right') {
      this.held.add(a);
      this.pointerX = null;
      e.preventDefault();
      return;
    }
    if (e.repeat) return;
    if (a === 'launch') {
      this.actionQueued = true;
      this.held.add('launch');
    }
    e.preventDefault();
    this.onAction(a, e);
  };

  private keyup = (e: KeyboardEvent) => {
    const a = actionForCode(this.settings(), e.code);
    if (a) this.held.delete(a);
  };

  private blur = () => this.held.clear();

  private pdown = (e: PointerEvent) => {
    this.activity();
    if (!this.enabled) return;
    if (e.pointerType === 'touch') {
      // relative drag: the finger never hides the paddle
      this.touchStartX = e.clientX;
      this.touchPaddleX = this.paddleX();
      this.pointerActive = true;
      this.tapStart = performance.now();
      this.tapMoved = false;
    } else if (this.settings().mouse) {
      this.pointerX = this.toField(e.clientX);
      this.actionQueued = true;
      this.onAction('launch');
    }
  };
  private tapStart = 0;
  private tapMoved = false;

  private pmove = (e: PointerEvent) => {
    this.activity();
    if (!this.enabled) return;
    if (e.pointerType === 'touch') {
      if (!this.pointerActive) return;
      const dx = (this.toField(e.clientX) - this.toField(this.touchStartX)) * 1.4;
      if (Math.abs(e.clientX - this.touchStartX) > 6) this.tapMoved = true;
      this.pointerX = this.touchPaddleX + dx;
    } else if (this.settings().mouse) {
      this.pointerX = this.toField(e.clientX);
    }
  };

  private pup = (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      this.pointerActive = false;
      if (!this.tapMoved && performance.now() - this.tapStart < 350) {
        this.actionQueued = true;
        this.onAction('launch');
      }
    }
  };

  /** Poll gamepads (called every frame). */
  private pollPad() {
    const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
    let axis = 0;
    const now: boolean[] = [];
    for (const gp of pads) {
      if (!gp) continue;
      const ax = gp.axes[0] ?? 0;
      if (Math.abs(ax) > 0.25) axis = ax;
      if (gp.buttons[14]?.pressed) axis = -1;
      if (gp.buttons[15]?.pressed) axis = 1;
      gp.buttons.forEach((b, i) => (now[i] = now[i] || b.pressed));
    }
    const edge = (i: number) => now[i] && !this.padPrev[i];
    if (axis !== 0 || now.some(Boolean)) this.activity();
    if (edge(0) || edge(7)) {
      this.actionQueued = true;
      this.onAction('launch');
    }
    if (edge(9)) this.onAction('pause');
    if (edge(3)) this.onAction('view');
    this.padAxis = axis;
    this.padPrev = now;
    if (axis !== 0) this.pointerX = null;
  }

  read(): InputState {
    this.pollPad();
    const pad = this.padAxis;
    const st: InputState = {
      left: this.held.has('left') || pad < -0.25,
      right: this.held.has('right') || pad > 0.25,
      pointerX: this.enabled ? this.pointerX : null,
      action: this.actionQueued,
      fireHeld: this.held.has('launch') || !!this.padPrev[0],
    };
    this.actionQueued = false;
    return st;
  }
}
