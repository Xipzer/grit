/**
 * On-screen touch controls for iPhone/iPad (and any coarse pointer):
 * a floating left stick to move, drag anywhere else to look, and action
 * buttons that press the same keys and edges as the keyboard.
 *
 * Interaction choices follow the nxnative iOS front end: a touch owns one
 * control from touch-down (so moving and looking work at once), the stick
 * centres where the finger lands and drags along, and every control keeps
 * clear of the safe-area insets. Targets are 44 px or larger.
 */
import type { Input } from '../game/Input';
import { codeFor, keyLabel } from '../game/keybinds';
import { currentUiScale } from '../game/accessibility';

export interface TouchControlHooks {
  /** Tap a hotbar slot. */
  selectHotbar(i: number): void;
  /** Run a keyboard shortcut (E, V, Tab, Q) through the game's handler. */
  pressKey(code: string): void;
}

/** Look sensitivity per touch pixel: a 200 px drag turns about 63°. */
const LOOK_SENSITIVITY = 0.0055;
/** Pixels of stick travel that mean full speed. */
const STICK_RADIUS = 54;

const clamp = (v: number, lo = -1, hi = 1): number => Math.max(lo, Math.min(hi, v));

export class TouchControls {
  private root: HTMLElement;
  private stick: HTMLElement;
  private knob: HTMLElement;
  private hint: HTMLElement;
  private pointers = new Map<number, { kind: 'stick' | 'look'; x: number; y: number }>();
  private stickOrigin = { x: 0, y: 0 };
  private menuOpen = false;
  private hintDone = false;

  constructor(private input: Input, private hooks: TouchControlHooks) {
    document.body.classList.add('touch');
    this.root = document.getElementById('touch')!;
    this.stick = document.getElementById('touch-stick')!;
    this.knob = document.getElementById('touch-knob')!;
    this.hint = document.getElementById('touch-hint')!;

    const canvas = document.querySelector('canvas')!;
    canvas.addEventListener('pointerdown', (e) => this.down(e, canvas));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.up(e));

    for (const btn of this.root.querySelectorAll<HTMLButtonElement>('button[data-touch]')) {
      const press = (down: boolean): void => this.press(btn, down);
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        btn.setPointerCapture(e.pointerId);
        press(true);
      });
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
        btn.addEventListener(type, () => press(false));
      }
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    // A tap on a hotbar slot selects it; in build mode the build bar picks
    // the piece with the same digit shortcut as the keyboard.
    this.refreshKeyLabels();
    const hotbar = document.getElementById('hotbar')!;
    hotbar.addEventListener('pointerdown', (e) => {
      const slot = (e.target as HTMLElement).closest('.slot');
      if (!slot || !hotbar.contains(slot)) return;
      const i = [...hotbar.querySelectorAll('.slot')].indexOf(slot as HTMLElement);
      if (i >= 0) this.hooks.selectHotbar(i);
    });
    const buildbar = document.getElementById('buildbar')!;
    buildbar.addEventListener('pointerdown', (e) => {
      const mat = (e.target as HTMLElement).closest('.bmat');
      if (mat && buildbar.contains(mat)) {
        const i = [...buildbar.querySelectorAll('.bmat')].indexOf(mat as HTMLElement);
        if (i >= 0) this.hooks.pressKey(`Digit${i + 5}`);
        return;
      }
      const slot = (e.target as HTMLElement).closest('.bslot');
      if (!slot || !buildbar.contains(slot)) return;
      const i = [...buildbar.querySelectorAll('.bslot')].indexOf(slot as HTMLElement);
      if (i >= 0) this.hooks.pressKey(`Digit${i + 1}`);
    });
  }

  /** Hide the controls while a pause menu is open (the menu owns input). */
  setMenuOpen(open: boolean): void {
    if (open === this.menuOpen) return;
    this.menuOpen = open;
    this.root.classList.toggle('menu-open', open);
    if (open) this.releaseAll();
  }

  /** Touch-down on the canvas: left lower area grabs the stick, anything
   *  else looks around. Mouse pointers stay with Input. */
  private down(e: PointerEvent, canvas: HTMLCanvasElement): void {
    if (e.pointerType !== 'touch' || this.menuOpen) return;
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic event */ }
    const stickTaken = [...this.pointers.values()].some((t) => t.kind === 'stick');
    const inStickZone = e.clientX < window.innerWidth * 0.45 && e.clientY > window.innerHeight * 0.35;
    if (!stickTaken && inStickZone) {
      this.pointers.set(e.pointerId, { kind: 'stick', x: e.clientX, y: e.clientY });
      this.stickOrigin = { x: e.clientX, y: e.clientY };
      this.placeStick(e.clientX, e.clientY);
    } else {
      this.pointers.set(e.pointerId, { kind: 'look', x: e.clientX, y: e.clientY });
    }
  }

  private move(e: PointerEvent): void {
    const t = this.pointers.get(e.pointerId);
    if (!t) return;
    if (t.kind === 'stick') {
      const dx = clamp((e.clientX - this.stickOrigin.x) / STICK_RADIUS) * STICK_RADIUS;
      const dy = clamp((e.clientY - this.stickOrigin.y) / STICK_RADIUS) * STICK_RADIUS;
      this.input.stickX = dx / STICK_RADIUS;
      this.input.stickY = -dy / STICK_RADIUS;
      const k = currentUiScale();
      this.knob.style.transform = `translate(${dx / k}px, ${dy / k}px)`;
    } else {
      this.input.lookBy(e.clientX - t.x, e.clientY - t.y, LOOK_SENSITIVITY);
      t.x = e.clientX;
      t.y = e.clientY;
      if (!this.hintDone) {
        this.hintDone = true;
        this.hint.classList.add('hidden');
      }
    }
  }

  private up(e: PointerEvent): void {
    const t = this.pointers.get(e.pointerId);
    if (!t) return;
    this.pointers.delete(e.pointerId);
    if (t.kind === 'stick') this.resetStick();
  }

  /** Park the stick back at its CSS home and zero its axes. */
  private resetStick(): void {
    this.input.stickX = this.input.stickY = 0;
    this.knob.style.transform = '';
    this.stick.style.left = '';
    this.stick.style.top = '';
    this.stick.style.bottom = '';
    this.stick.classList.remove('active');
  }

  private placeStick(x: number, y: number): void {
    // #touch zooms with the UI scale: convert screen px into its own px.
    const k = currentUiScale();
    this.stick.style.left = `${x / k}px`;
    this.stick.style.top = `${y / k}px`;
    this.stick.style.bottom = 'auto';
    this.stick.classList.add('active');
  }

  private press(btn: HTMLButtonElement, down: boolean): void {
    const action = btn.dataset.touch!;
    btn.classList.toggle('active', down);
    if (action === 'harvest') this.input.touchPrimary(down);
    else if (action === 'place') this.input.touchSecondary(down);
    else if (action === 'jump') this.input.setVirtual(codeFor('jump'), down);
    // Action buttons follow the rebindable map, so a rebound key keeps the
    // touch button working; menu keys are fixed shortcuts.
    else if (action === 'interact') { if (down) this.hooks.pressKey(codeFor('interact')); }
    else if (action === 'build') { if (down) this.hooks.pressKey(codeFor('build')); }
    else if (down) this.hooks.pressKey(action);
  }

  /** Keep the action buttons' key hints in step with a rebind. */
  refreshKeyLabels(): void {
    const el = this.root.querySelector<HTMLElement>('button[data-touch="interact"]');
    if (el) el.textContent = keyLabel(codeFor('interact'));
  }

  /** Drop every held touch (menu opened, page hidden). */
  private releaseAll(): void {
    this.pointers.clear();
    this.resetStick();
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>('button[data-touch].active')) {
      this.press(btn, false);
    }
  }
}
