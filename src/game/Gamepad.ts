/**
 * Gamepad API input. Polled once per frame from Game.update (the API has
 * no button events), it turns the first connected pad into the same
 * actions as the keyboard and mouse:
 *
 *  - play:   left stick moves, right stick looks (radial deadzone, curve,
 *            sensitivity, optional invert), triggers harvest / place,
 *            bumpers step the hotbar, face buttons jump / interact / build /
 *            reload, View / D-pad open menus, Menu pauses
 *  - menu:   D-pad or left stick move the focus, A presses, B goes back
 *  - map:    left stick pans, RT / LT zoom, A drops or removes a waypoint
 *  - pause:  D-pad picks a pause-screen button, A / Menu resumes
 *  - capture: the next button press is bound to the action being edited
 *
 * Everything gameplay-side goes through Input (held state, edges, the
 * wheel) or replays the keyboard shortcut, so pad and keyboard never
 * diverge.
 */
import type { Input } from './Input';
import { codeFor } from './keybinds';
import {
  GamepadSettings, PAD_BUTTONS, PadAction, radialDeadzone,
} from './gamepadSettings';
import type { NavDir } from '../ui/PadNav';

export type PadMode = 'play' | 'menu' | 'map' | 'pause' | 'capture';

export interface PadHooks {
  mode(): PadMode;
  settings(): GamepadSettings;
  /** Any button or stick moved: prompts switch to the controller. */
  onActivity(): void;
  /** Replay one keyboard shortcut through the game's key handler. */
  tap(code: string): void;
  pause(): void;
  resume(): void;
  back(): void;
  navMove(dir: NavDir): void;
  navConfirm(): void;
  /** Inventory shortcuts in menus: X quick-move, Y split half, RB drop,
   *  RT loot all, LT deposit all. */
  menuExtra?(kind: 'quick' | 'split' | 'drop' | 'lootAll' | 'depositAll'): void;
  mapPan(dx: number, dy: number): void;
  mapZoom(factor: number): void;
  mapToggleWaypoint(): void;
  /** D-pad left / right in play (build mode cycles the material). */
  side(dir: -1 | 1): void;
  capture(button: number): void;
}

/** Turn rate at full stick, rad/s, before the sensitivity multiplier. */
const LOOK_RATE = 2.6;
/** Vertical look is a little slower, as on most console shooters. */
const LOOK_PITCH_SCALE = 0.75;
/** Stick response curve: fine aim near the centre, fast turns at the rim. */
const LOOK_CURVE = 1.6;
const NAV_FIRST = 0.35;
const NAV_REPEAT = 0.12;

export class PadController {
  /** id of the pad being read, or null when none is connected. */
  connected: string | null = null;
  /** Last raw pad state, for tooling and the settings readout. */
  readonly pressed: boolean[] = new Array(PAD_BUTTONS).fill(false);
  private prevMode: PadMode = 'play';
  private navDir: NavDir | null = null;
  private navHold = 0;
  private holding = { harvest: false, place: false, jump: false, sprint: false };

  constructor(private input: Input, private hooks: PadHooks) {}

  /** The first connected pad, preferring the standard mapping. */
  private readPad(): Gamepad | null {
    const list = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    let fallback: Gamepad | null = null;
    for (const p of list ?? []) {
      if (!p || !p.connected) continue;
      if (p.mapping === 'standard') return p;
      fallback ??= p;
    }
    return fallback;
  }

  update(dt: number): void {
    const pad = this.readPad();
    if (!pad) {
      if (this.connected) this.releaseHeld();
      this.connected = null;
      return;
    }
    this.connected = pad.id;
    const s = this.hooks.settings();
    const now: boolean[] = [];
    for (let i = 0; i < PAD_BUTTONS; i++) {
      const b = pad.buttons[i];
      now[i] = !!b && (b.pressed || b.value > 0.5);
    }
    const ax = (i: number): number => Number(pad.axes[i] ?? 0) || 0;
    const [lx, ly] = radialDeadzone(ax(0), ax(1), s.deadzone);
    const [rx, ry] = radialDeadzone(ax(2), ax(3), s.deadzone);
    // Triggers feed the aircraft collective (lift) as well as menu actions.
    this.input.padLT = pad.buttons[6]?.value ?? 0;
    this.input.padRT = pad.buttons[7]?.value ?? 0;
    const down = (i: number): boolean => now[i] && !this.pressed[i];
    const anyDown = now.some((v, i) => v && !this.pressed[i]);
    if (anyDown || lx || ly || rx || ry) this.hooks.onActivity();

    const mode = this.hooks.mode();
    if (mode !== this.prevMode) {
      // Leaving play must not leave a trigger or jump held.
      if (this.prevMode === 'play') this.releaseHeld();
      this.navDir = null;
      this.prevMode = mode;
    }
    const bind = s.bindings;
    const action = (a: PadAction): number => bind[a];

    if (mode === 'capture') {
      const i = now.findIndex((v, k) => v && !this.pressed[k]);
      if (i >= 0) this.hooks.capture(i);
    } else if (mode === 'menu' || mode === 'pause') {
      this.navigate(dt, now, lx, ly);
      if (down(0)) this.hooks.navConfirm();
      if (down(1)) this.hooks.back();
      if (down(action('pause'))) {
        if (mode === 'pause') this.hooks.resume(); else this.hooks.back();
      }
      // The menu shortcuts close their own panel, as on the keyboard (unless
      // bound to the D-pad, which navigates inside menus).
      if (mode === 'menu') {
        const dpad = (i: number): boolean => i >= 12 && i <= 15;
        if (down(action('inventory')) && !dpad(action('inventory'))) this.hooks.tap('Tab');
        if (down(action('craft')) && !dpad(action('craft'))) this.hooks.tap('KeyQ');
        if (down(2)) this.hooks.menuExtra?.('quick');
        if (down(3)) this.hooks.menuExtra?.('split');
        if (down(5)) this.hooks.menuExtra?.('drop');
        if (down(7)) this.hooks.menuExtra?.('lootAll');
        if (down(6)) this.hooks.menuExtra?.('depositAll');
      }
    } else if (mode === 'map') {
      if (lx || ly) this.hooks.mapPan(lx * 420 * dt, ly * 420 * dt);
      const zin = pad.buttons[7]?.value ?? 0, zout = pad.buttons[6]?.value ?? 0;
      if (zin > 0.1) this.hooks.mapZoom(1 + zin * 1.6 * dt);
      if (zout > 0.1) this.hooks.mapZoom(1 / (1 + zout * 1.6 * dt));
      if (down(0)) this.hooks.mapToggleWaypoint();
      if (down(1) || down(action('map')) || down(action('pause'))) this.hooks.back();
    } else {
      this.play(dt, now, down, lx, ly, rx, ry, s);
    }
    for (let i = 0; i < PAD_BUTTONS; i++) this.pressed[i] = now[i];
  }

  private play(
    dt: number, now: boolean[], down: (i: number) => boolean,
    lx: number, ly: number, rx: number, ry: number, s: GamepadSettings,
  ): void {
    const input = this.input;
    const b = s.bindings;
    // Movement: stick up is forward.
    input.padX = lx;
    input.padY = -ly;
    // Look: curved response, then rate x sensitivity x dt (radians).
    const mag = Math.hypot(rx, ry);
    if (mag > 0) {
      const k = (mag ** LOOK_CURVE / mag) * LOOK_RATE * s.lookSensitivity * dt;
      input.lookBy(rx * k, (s.invertY ? -ry : ry) * k * LOOK_PITCH_SCALE, 1);
    }
    // Held actions follow the button state.
    const hold = (key: keyof PadController['holding'], on: boolean, apply: (v: boolean) => void): void => {
      if (this.holding[key] === on) return;
      this.holding[key] = on;
      apply(on);
    };
    hold('harvest', now[b.harvest], (v) => input.touchPrimary(v));
    hold('place', now[b.place], (v) => input.touchSecondary(v));
    hold('jump', now[b.jump], (v) => input.setVirtual(codeFor('jump'), v));
    hold('sprint', now[b.sprint], (v) => input.setVirtual('ShiftLeft', v));
    // Edges.
    if (down(b.hotbarPrev)) input.addWheel(-1);
    if (down(b.hotbarNext)) input.addWheel(1);
    if (down(b.interact)) this.hooks.tap(codeFor('interact'));
    if (down(b.build)) this.hooks.tap(codeFor('build'));
    if (down(b.reload)) this.hooks.tap('KeyR');
    if (down(b.inventory)) this.hooks.tap('Tab');
    if (down(b.craft)) this.hooks.tap('KeyQ');
    if (down(b.map)) this.hooks.tap('KeyM');
    if (down(b.pause)) this.hooks.pause();
    const bound = new Set(Object.values(b));
    if (down(14) && !bound.has(14)) this.hooks.side(-1);
    if (down(15) && !bound.has(15)) this.hooks.side(1);
  }

  /** D-pad / stick focus movement with a hold-to-repeat. */
  private navigate(dt: number, now: boolean[], lx: number, ly: number): void {
    let dir: NavDir | null = null;
    if (now[12] || ly < -0.6) dir = 'up';
    else if (now[13] || ly > 0.6) dir = 'down';
    else if (now[14] || lx < -0.6) dir = 'left';
    else if (now[15] || lx > 0.6) dir = 'right';
    if (!dir) { this.navDir = null; return; }
    if (dir !== this.navDir) {
      this.navDir = dir;
      this.navHold = 0;
      this.hooks.navMove(dir);
      return;
    }
    this.navHold += dt;
    if (this.navHold >= NAV_FIRST) {
      this.navHold -= NAV_REPEAT;
      this.hooks.navMove(dir);
    }
  }

  /** Drop every held gameplay input (menu opened, pad unplugged). */
  releaseHeld(): void {
    const input = this.input;
    input.padX = input.padY = 0;
    if (this.holding.harvest) input.touchPrimary(false);
    if (this.holding.place) input.touchSecondary(false);
    if (this.holding.jump) input.setVirtual(codeFor('jump'), false);
    if (this.holding.sprint) input.setVirtual('ShiftLeft', false);
    this.holding = { harvest: false, place: false, jump: false, sprint: false };
  }
}
