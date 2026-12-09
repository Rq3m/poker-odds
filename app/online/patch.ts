/**
 * Brings el's children in line with html, reusing every node that still fits, so scroll
 * containers keep their scrollTop and a focused field keeps focus, caret and what was typed.
 * Nodes match by tag and by `data-key` (or `id`) when they have one: a different key is a new node.
 */
export function morph(el: Host, html: string): void {
  const t = el.ownerDocument.createElement('template');
  t.innerHTML = html;
  patchChildren(el, t.content, el.ownerDocument.activeElement);
}

/** The few DOM members patching needs, so it runs (and is tested) without a browser. */
export interface PNode {
  readonly nodeType: number;
  readonly nodeName: string;
  nodeValue: string | null;
  readonly firstChild: PNode | null;
  readonly nextSibling: PNode | null;
  readonly textContent: string | null;
  insertBefore(node: PNode, child: PNode | null): unknown;
  removeChild(node: PNode): unknown;
}

interface PElement extends PNode {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  hasAttribute(name: string): boolean;
  getAttributeNames(): string[];
}

interface Host extends PElement {
  readonly ownerDocument: {
    createElement(tag: 'template'): { innerHTML: string; readonly content: PNode };
    readonly activeElement: unknown;
  };
}

const key = (n: PNode): string | null =>
  n.nodeType === 1 ? ((n as PElement).getAttribute('data-key') ?? ((n as PElement).getAttribute('id') || null)) : null;

function same(a: PNode, b: PNode): boolean {
  if (a.nodeType !== b.nodeType) return false;
  if (a.nodeType !== 1) return true;
  return a.nodeName === b.nodeName && key(a) === key(b);
}

const findFrom = (n: PNode | null, like: PNode): boolean => {
  for (; n; n = n.nextSibling) if (same(n, like)) return true;
  return false;
};

/** Moves `from`'s children into `into`, keeping the nodes of `into` that match. */
export function patchChildren(into: PNode, from: PNode, focused: unknown): void {
  let a = into.firstChild;
  let b = from.firstChild;
  while (b) {
    const next = b.nextSibling;
    if (a && same(a, b)) {
      update(a, b, focused);
      a = a.nextSibling;
      b = next;
    } else if (a && !findFrom(next, a) && findFrom(a.nextSibling, b)) {
      const gone = a;
      a = a.nextSibling;
      into.removeChild(gone);
    } else {
      into.insertBefore(b, a);
      b = next;
    }
  }
  while (a) {
    const n = a.nextSibling;
    into.removeChild(a);
    a = n;
  }
}

function update(a: PNode, b: PNode, focused: unknown): void {
  if (a.nodeType !== 1) {
    if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue;
    return;
  }
  const x = a as PElement;
  const y = b as PElement;
  for (const name of [...x.getAttributeNames()]) if (!y.hasAttribute(name)) x.removeAttribute(name);
  for (const name of y.getAttributeNames()) {
    const value = y.getAttribute(name)!;
    if (x.getAttribute(name) !== value) x.setAttribute(name, value);
  }
  const field = x as PElement & { value: string; checked: boolean };
  if (x.nodeName === 'TEXTAREA') {
    if (x !== focused && field.value !== y.textContent) field.value = y.textContent ?? '';
    return;
  }
  if (x.nodeName === 'INPUT' && x !== focused) {
    const type = x.getAttribute('type');
    if (type === 'checkbox' || type === 'radio') field.checked = y.hasAttribute('checked');
    else if (type !== 'file') {
      const value = y.getAttribute('value') ?? '';
      if (field.value !== value) field.value = value;
    }
  }
  patchChildren(x, y, focused);
}
