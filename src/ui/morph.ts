/**
 * Update `root`'s children to match `html` while keeping every element
 * whose position and tag did not change. Panels that redraw on server
 * pushes use it so a count changing under the pointer does not swap the
 * button being clicked (or the focused field) for a new node.
 */
export function morphInto(root: Element, html: string): void {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  morphChildren(root, tpl.content);
}

function morphChildren(from: Node, to: Node): void {
  const want = [...to.childNodes];
  const have = [...from.childNodes];
  for (let i = 0; i < want.length; i++) {
    const a = have[i];
    const b = want[i];
    if (!a) { from.appendChild(b); continue; }
    if (!sameKind(a, b)) { from.replaceChild(b, a); continue; }
    if (a.nodeType === Node.ELEMENT_NODE) {
      syncAttributes(a as Element, b as Element);
      morphChildren(a, b);
    } else if (a.nodeValue !== b.nodeValue) {
      a.nodeValue = b.nodeValue;
    }
  }
  for (let i = have.length - 1; i >= want.length; i--) from.removeChild(have[i]);
}

/** Attributes that name what a control acts on: an element whose
 *  identity changed is another control, rebuilt rather than relabelled (a
 *  kept Buy / Craft / Cook button must never switch to another target). */
const IDENTITY = ['data-item', 'data-listing', 'data-recipe', 'data-smelt-batch', 'data-cook', 'data-cook-row', 'id'];

/** Classes the UI adds at runtime (controller focus, a drag in flight, a
 *  one-shot animation) that rendered markup never carries: a patch keeps
 *  them, or a server push mid-drag would drop the drag source and the pad
 *  focus ring. */
const TRANSIENT = ['pad-focus', 'drag-src', 'drag-over', 'ping'];

function sameKind(a: Node, b: Node): boolean {
  if (a.nodeType !== b.nodeType) return false;
  if (a.nodeType !== Node.ELEMENT_NODE) return true;
  const ea = a as Element, eb = b as Element;
  if (ea.tagName !== eb.tagName || !IDENTITY.every((k) => ea.getAttribute(k) === eb.getAttribute(k))) return false;
  // A control is kept only while it is the same control in the same state:
  // any change to what it does or whether it can be used (a data-* target,
  // disabled, type, value) gives a fresh node, so its enabled state always
  // is the freshly rendered markup, never a patched leftover.
  if (CONTROLS.has(ea.tagName)) return controlKey(ea) === controlKey(eb);
  return true;
}

const CONTROLS = new Set(['BUTTON', 'INPUT', 'SELECT', 'OPTION', 'TEXTAREA']);
const COSMETIC = new Set(['class', 'title', 'style', 'aria-label', 'aria-pressed', 'aria-selected']);

function controlKey(el: Element): string {
  return [...el.attributes].filter((x) => !COSMETIC.has(x.name)).map((x) => `${x.name}=${x.value}`).sort().join('&');
}

function syncAttributes(a: Element, b: Element): void {
  const keep = TRANSIENT.filter((c) => a.classList.contains(c));
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  for (const c of keep) a.classList.add(c);
}
