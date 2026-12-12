/**
 * Controller options: stick deadzone, look sensitivity, invert-Y and the
 * button for each action, saved per device like the keyboard binds.
 *
 * Button indices follow the W3C "standard" gamepad mapping, which Chrome,
 * Edge, Firefox and Safari report for Xbox, PlayStation and Switch Pro pads:
 * 0 A/Cross, 1 B/Circle, 2 X/Square, 3 Y/Triangle, 4 LB, 5 RB, 6 LT, 7 RT,
 * 8 View/Share, 9 Menu/Options, 10 L3, 11 R3, 12-15 D-pad up/down/left/right.
 */

export type PadAction =
  | 'jump' | 'interact' | 'build' | 'reload' | 'harvest' | 'place'
  | 'hotbarPrev' | 'hotbarNext' | 'sprint' | 'inventory' | 'craft' | 'map' | 'pause';

export interface PadBindDef {
  id: PadAction;
  group: string;
  label: string;
  def: number;
}

export const PAD_BINDS: PadBindDef[] = [
  { id: 'jump', group: 'Move', label: 'Jump', def: 0 },
  { id: 'sprint', group: 'Move', label: 'Sprint (hold)', def: 10 },
  { id: 'harvest', group: 'Hands', label: 'Harvest / fire', def: 7 },
  { id: 'place', group: 'Hands', label: 'Place / aim', def: 6 },
  { id: 'interact', group: 'Hands', label: 'Interact / use', def: 2 },
  { id: 'reload', group: 'Hands', label: 'Reload / drink', def: 1 },
  { id: 'build', group: 'Hands', label: 'Build mode', def: 3 },
  { id: 'hotbarPrev', group: 'Hotbar', label: 'Previous slot', def: 4 },
  { id: 'hotbarNext', group: 'Hotbar', label: 'Next slot', def: 5 },
  { id: 'inventory', group: 'Menus', label: 'Inventory', def: 8 },
  { id: 'craft', group: 'Menus', label: 'Crafting', def: 12 },
  { id: 'map', group: 'Menus', label: 'World map', def: 13 },
  { id: 'pause', group: 'Menus', label: 'Pause', def: 9 },
];

export type PadBindings = Record<PadAction, number>;

export interface GamepadSettings {
  /** Radial stick deadzone, 0.05 .. 0.4. */
  deadzone: number;
  /** Look speed multiplier, 0.3 .. 3. */
  lookSensitivity: number;
  invertY: boolean;
  bindings: PadBindings;
}

export const GAMEPAD_STORAGE_KEY = 'grit-gamepad-v1';
export const PAD_BUTTONS = 17;

/** Short labels for each standard button (Xbox naming, the common case). */
export const PAD_BUTTON_LABELS = [
  'A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'L3', 'R3', 'D↑', 'D↓', 'D←', 'D→', 'Home',
];

export function padButtonLabel(i: number): string {
  return PAD_BUTTON_LABELS[i] ?? `B${i}`;
}

export function defaultPadBindings(): PadBindings {
  const out = {} as PadBindings;
  for (const b of PAD_BINDS) out[b.id] = b.def;
  return out;
}

export function defaultGamepadSettings(): GamepadSettings {
  return { deadzone: 0.18, lookSensitivity: 1, invertY: false, bindings: defaultPadBindings() };
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const round2 = (v: number): number => Math.round(v * 100) / 100;

/**
 * Coerce anything into a valid setting. Bindings: unknown actions dropped,
 * missing ones take their default, a duplicate button swaps with its owner
 * (same rule as the keyboard map).
 */
export function normalizeGamepadSettings(raw: Partial<GamepadSettings> | null | undefined): GamepadSettings {
  const d = defaultGamepadSettings();
  const dz = Number(raw?.deadzone);
  const ls = Number(raw?.lookSensitivity);
  const bindings = { ...d.bindings };
  const src = (raw?.bindings ?? {}) as Partial<Record<string, unknown>>;
  for (const b of PAD_BINDS) {
    const v = Number(src[b.id]);
    if (!Number.isInteger(v) || v < 0 || v >= PAD_BUTTONS) continue;
    const owner = PAD_BINDS.find((o) => o.id !== b.id && bindings[o.id] === v);
    if (owner) bindings[owner.id] = bindings[b.id];
    bindings[b.id] = v;
  }
  return {
    deadzone: Number.isFinite(dz) ? round2(clamp(dz, 0.05, 0.4)) : d.deadzone,
    lookSensitivity: Number.isFinite(ls) ? round2(clamp(ls, 0.3, 3)) : d.lookSensitivity,
    invertY: typeof raw?.invertY === 'boolean' ? raw.invertY : d.invertY,
    bindings,
  };
}

/** Bind (or swap) one action's button. */
export function withPadBinding(s: GamepadSettings, action: PadAction, button: number): GamepadSettings {
  if (!Number.isInteger(button) || button < 0 || button >= PAD_BUTTONS) return s;
  const bindings = { ...s.bindings };
  const owner = PAD_BINDS.find((o) => o.id !== action && bindings[o.id] === button);
  if (owner) bindings[owner.id] = bindings[action];
  bindings[action] = button;
  return { ...s, bindings };
}

export function loadGamepadSettings(): GamepadSettings | null {
  try {
    const raw = localStorage.getItem(GAMEPAD_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GamepadSettings> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeGamepadSettings(parsed);
  } catch {
    return null;
  }
}

export function saveGamepadSettings(s: GamepadSettings): void {
  try {
    localStorage.setItem(GAMEPAD_STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Private mode / storage full: the choice lives for this session.
  }
}

/**
 * Radial deadzone with a rescale, so the stick reaches full speed at the
 * rim and never jumps at the deadzone edge. Returns [x, y], each -1..1.
 */
export function radialDeadzone(x: number, y: number, dz: number): [number, number] {
  const mag = Math.hypot(x, y);
  if (mag <= dz) return [0, 0];
  const k = Math.min(1, (mag - dz) / (1 - dz)) / mag;
  return [x * k, y * k];
}
