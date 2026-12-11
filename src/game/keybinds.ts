/**
 * Rebindable gameplay keys (move, jump, interact, build), saved per device
 * in localStorage like the graphics options.
 *
 * One live map backs every reader: Input asks `codeFor('forward')` each
 * frame and Game matches events with `isAction`, so a rebind applies on the
 * next key press with no restart. A code can belong to one action only:
 * binding a key that another action owns swaps the two.
 */

export type KeybindAction =
  | 'forward' | 'back' | 'left' | 'right' | 'jump' | 'interact' | 'build';

export interface KeybindDef {
  id: KeybindAction;
  group: string;
  label: string;
  def: string;
}

/** Menu order: groups render in this order, rows inside a group likewise. */
export const KEYBINDS: KeybindDef[] = [
  { id: 'forward', group: 'Move', label: 'Forward', def: 'KeyW' },
  { id: 'back', group: 'Move', label: 'Back', def: 'KeyS' },
  { id: 'left', group: 'Move', label: 'Left', def: 'KeyA' },
  { id: 'right', group: 'Move', label: 'Right', def: 'KeyD' },
  { id: 'jump', group: 'Move', label: 'Jump', def: 'Space' },
  { id: 'interact', group: 'Actions', label: 'Interact / use', def: 'KeyE' },
  { id: 'build', group: 'Actions', label: 'Build mode', def: 'KeyV' },
];

export type Keybinds = Record<KeybindAction, string>;

export const KEYBINDS_STORAGE_KEY = 'grit-keybinds-v1';

const ACTIONS = KEYBINDS.map((b) => b.id);

export function defaultKeybinds(): Keybinds {
  const out = {} as Keybinds;
  for (const b of KEYBINDS) out[b.id] = b.def;
  return out;
}

/** A KeyboardEvent.code we are willing to store (letters, digits, named keys). */
export function isBindableCode(code: unknown): code is string {
  return typeof code === 'string' && /^[A-Za-z][A-Za-z0-9]{0,31}$/.test(code);
}

/** Modifier keys alone would fire their action on every sprint/dodge. */
export function isModifierCode(code: string): boolean {
  return /^(Shift|Control|Alt|Meta|CapsLock)/.test(code);
}

/**
 * Coerce anything (a saved entry, a UI value) into a complete, conflict-free
 * map: unknown actions are dropped, missing ones take their default, and a
 * duplicate code is resolved by swapping with the action that owned it.
 */
export function normalizeKeybinds(raw: Partial<Record<string, unknown>> | null | undefined): Keybinds {
  const out = defaultKeybinds();
  if (!raw || typeof raw !== 'object') return out;
  const owner = new Map<string, KeybindAction>();
  for (const a of ACTIONS) owner.set(out[a], a);
  for (const a of ACTIONS) {
    const code = raw[a];
    if (!isBindableCode(code)) continue;
    const other = owner.get(code);
    if (other === a) continue;
    const prev = out[a];
    out[a] = code;
    owner.set(code, a);
    if (other && other !== a) {
      out[other] = prev;
      owner.set(prev, other);
    } else {
      owner.delete(prev);
    }
  }
  return out;
}

export function loadKeybinds(): Keybinds | null {
  try {
    const raw = localStorage.getItem(KEYBINDS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Record<string, unknown>> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeKeybinds(parsed);
  } catch {
    return null;
  }
}

export function saveKeybinds(k: Keybinds): void {
  try {
    localStorage.setItem(KEYBINDS_STORAGE_KEY, JSON.stringify(k));
  } catch {
    // Private mode / storage full: the choice lives for this session.
  }
}

// ---- the live map every reader shares -------------------------------

let live: Keybinds | null = null;

/** Current bindings (loaded from this device on first use). */
export function keybinds(): Keybinds {
  if (!live) live = loadKeybinds() ?? defaultKeybinds();
  return live;
}

/** The code currently bound to an action. */
export function codeFor(action: KeybindAction): string {
  return keybinds()[action];
}

/** True when a key event's code is the current binding of an action. */
export function isAction(code: string, action: KeybindAction): boolean {
  return keybinds()[action] === code;
}

/** The action a code is bound to, if any. */
export function actionForCode(code: string): KeybindAction | null {
  const k = keybinds();
  for (const a of ACTIONS) if (k[a] === code) return a;
  return null;
}

/** Bind (or swap) a key and persist. Returns the live map. */
export function setKeybind(action: KeybindAction, code: string): Keybinds {
  const k = keybinds();
  if (!isBindableCode(code)) return k;
  const prev = k[action];
  if (prev === code) return k;
  const other = actionForCode(code);
  k[action] = code;
  if (other && other !== action) k[other] = prev;
  saveKeybinds(k);
  return k;
}

/** Restore the defaults and persist. Returns the live map. */
export function resetKeybinds(): Keybinds {
  const k = keybinds();
  Object.assign(k, defaultKeybinds());
  saveKeybinds(k);
  return k;
}

/** Human label for a KeyboardEvent.code: KeyW -> W, Space -> Space. */
export function keyLabel(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return `Num ${code.slice(6)}`;
  if (/^F[0-9]{1,2}$/.test(code)) return code;
  const named: Record<string, string> = {
    Space: 'Space', Tab: 'Tab', Escape: 'Esc', Enter: 'Enter', Backspace: 'Backspace',
    ShiftLeft: 'L Shift', ShiftRight: 'R Shift',
    ControlLeft: 'L Ctrl', ControlRight: 'R Ctrl',
    AltLeft: 'L Alt', AltRight: 'R Alt',
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
    Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\',
  };
  return named[code] ?? code.replace(/^(Key|Digit)/, '');
}
