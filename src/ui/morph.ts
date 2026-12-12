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

function sameKind(a: Node, b: Node): boolean {
  if (a.nodeType !== b.nodeType) return false;
  if (a.nodeType !== Node.ELEMENT_NODE) return true;
  const ea = a as Element, eb = b as Element;
  // A row for another item or listing is another row: rebuild it, never
  // relabel it (a kept Buy button must never switch to another listing).
  return ea.tagName === eb.tagName && ea.getAttribute('data-item') === eb.getAttribute('data-item')
    && ea.getAttribute('data-listing') === eb.getAttribute('data-listing');
}

function syncAttributes(a: Element, b: Element): void {
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
}
