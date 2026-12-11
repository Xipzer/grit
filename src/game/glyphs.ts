/**
 * Which input device the player is using right now, and the prompt glyph
 * for each action on that device. The HUD, build bar, toasts and menus ask
 * here, so prompts switch between keyboard and controller automatically.
 *
 * Only trusted (real) keyboard and mouse events switch back to keyboard:
 * the controller replays menu shortcuts as synthetic key events, and those
 * must not flip the prompts.
 */
import { codeFor, keyLabel } from './keybinds';
import { defaultPadBindings, padButtonLabel, type PadAction, type PadBindings } from './gamepadSettings';

export type InputDevice = 'kbm' | 'pad';

export type GlyphAction =
  | PadAction
  | 'confirm' | 'back' | 'navigate';

let device: InputDevice = 'kbm';
let padBindings: () => PadBindings = defaultPadBindings;
const listeners = new Set<(d: InputDevice) => void>();

export function inputDevice(): InputDevice {
  return device;
}

/** Switch the active device; listeners re-render their prompts. */
export function setInputDevice(d: InputDevice): void {
  if (d === device) return;
  device = d;
  if (typeof document !== 'undefined') document.body.dataset.input = d;
  for (const fn of listeners) fn(d);
}

export function onInputDeviceChange(fn: (d: InputDevice) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Where the controller bindings come from (the live settings). */
export function setPadBindingsSource(fn: () => PadBindings): void {
  padBindings = fn;
}

/** Watch real keyboard / mouse use (call once). */
export function watchKeyboardMouse(): void {
  const kbm = (e: Event): void => {
    if (e.isTrusted) setInputDevice('kbm');
  };
  window.addEventListener('keydown', kbm, true);
  window.addEventListener('mousedown', kbm, true);
  window.addEventListener('wheel', kbm, true);
}

/** Text label of the control for an action on the active device. */
export function glyph(action: GlyphAction, on: InputDevice = device): string {
  if (on === 'pad') {
    if (action === 'confirm') return 'A';
    if (action === 'back') return 'B';
    if (action === 'navigate') return 'D-pad';
    return padButtonLabel(padBindings()[action]);
  }
  switch (action) {
    case 'interact': return keyLabel(codeFor('interact'));
    case 'build': return keyLabel(codeFor('build'));
    case 'jump': return keyLabel(codeFor('jump'));
    case 'harvest': return 'LMB';
    case 'place': return 'RMB';
    case 'reload': return 'R';
    case 'sprint': return 'Shift';
    case 'hotbarPrev': case 'hotbarNext': return 'Wheel';
    case 'inventory': return 'Tab';
    case 'craft': return 'Q';
    case 'map': return 'M';
    case 'pause': case 'back': return 'Esc';
    case 'confirm': return 'Click';
    case 'navigate': return 'Mouse';
    default: return '';
  }
}

/** The same label as a styled key cap (face buttons get their badge). */
export function glyphHtml(action: GlyphAction, on: InputDevice = device): string {
  const label = glyph(action, on);
  const face = on === 'pad' && /^[ABXY]$/.test(label) ? ` pad-face pad-${label.toLowerCase()}` : on === 'pad' ? ' pad' : '';
  return `<kbd class="glyph${face}" data-glyph="${action}">${label}</kbd>`;
}

/**
 * Rewrite the keyboard prompts that gameplay code bakes into target hints
 * ("E · Open", "Hold LMB: gather wood", "RMB") for the active device and
 * the current key binds.
 */
export function localizePrompt(text: string, on: InputDevice = device): string {
  if (!text) return text;
  return text
    .replace(/(^|[^A-Za-z])E · /g, (_m, pre: string) => `${pre}${glyph('interact', on)} · `)
    .replace(/\bLMB\b/g, glyph('harvest', on))
    .replace(/\bRMB\b/g, glyph('place', on));
}
