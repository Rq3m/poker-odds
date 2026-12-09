import { describe, expect, it } from 'vitest';
import { patchChildren } from '../app/online/patch.ts';

/** Just enough of the DOM for patchChildren: a tree of elements and text nodes. */
class FakeNode {
  parent: FakeNode | null = null;
  kids: FakeNode[] = [];
  value = '';
  checked = false;
  scrollTop = 0;
  private attrs = new Map<string, string>();

  constructor(
    readonly nodeType: 1 | 3,
    readonly nodeName: string,
    public nodeValue: string | null = null,
  ) {}

  get firstChild(): FakeNode | null {
    return this.kids[0] ?? null;
  }
  get nextSibling(): FakeNode | null {
    const k = this.parent?.kids ?? [];
    return k[k.indexOf(this) + 1] ?? null;
  }
  get textContent(): string {
    return this.nodeType === 3 ? (this.nodeValue ?? '') : this.kids.map((k) => k.textContent).join('');
  }
  insertBefore(n: FakeNode, ref: FakeNode | null): FakeNode {
    n.parent?.removeChild(n);
    n.parent = this;
    this.kids.splice(ref ? this.kids.indexOf(ref) : this.kids.length, 0, n);
    return n;
  }
  removeChild(n: FakeNode): FakeNode {
    this.kids.splice(this.kids.indexOf(n), 1);
    n.parent = null;
    return n;
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  getAttributeNames(): string[] {
    return [...this.attrs.keys()];
  }
}

type Kid = FakeNode | string;

function el(tag: string, attrs: Record<string, string> = {}, ...kids: Kid[]): FakeNode {
  const n = new FakeNode(1, tag.toUpperCase());
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (tag === 'input') n.value = attrs.value ?? '';
  for (const k of kids) n.insertBefore(typeof k === 'string' ? new FakeNode(3, '#text', k) : k, null);
  return n;
}

const frag = (...kids: Kid[]) => el('#fragment', {}, ...kids);
const patch = (into: FakeNode, from: FakeNode, focused: FakeNode | null = null) => patchChildren(into, from, focused);
const html = (n: FakeNode): string =>
  n.nodeType === 3
    ? (n.nodeValue ?? '')
    : `<${n.nodeName.toLowerCase()}${n.getAttributeNames().map((a) => ` ${a}="${n.getAttribute(a)}"`).join('')}>${n.kids.map(html).join('')}</${n.nodeName.toLowerCase()}>`;

const sheet = (on: boolean, rows: string[]) =>
  frag(
    el('div', { class: 'scrim' }),
    el(
      'section',
      { class: 'sheet' },
      el('div', { class: 'sbody' }, ...rows.map((r) => el('p', {}, r)), el('button', { role: 'switch', 'aria-checked': String(on) })),
    ),
  );

describe('patching a sheet in place', () => {
  it('keeps the scroll container, so a tap deep in the menu does not jump to the top', () => {
    const root = el('div');
    patch(root, sheet(false, ['a', 'b', 'c']));
    const body = root.kids[1]!.kids[0]!;
    body.scrollTop = 640;
    patch(root, sheet(true, ['a', 'b', 'c']));
    expect(root.kids[1]!.kids[0]).toBe(body);
    expect(body.scrollTop).toBe(640);
    expect(body.kids.at(-1)!.getAttribute('aria-checked')).toBe('true');
    expect(html(root)).toBe(html(el('div', {}, ...sheet(true, ['a', 'b', 'c']).kids)));
  });

  it('ends with exactly the new markup when rows come and go, keeping the nodes around them', () => {
    const root = el('div');
    patch(root, sheet(false, ['a', 'b', 'c', 'd']));
    const body = root.kids[1]!.kids[0]!;
    const toggle = body.kids.at(-1)!;
    for (const rows of [['a', 'c', 'd'], ['a', 'x', 'c', 'd'], ['x', 'y', 'z', 'a', 'b'], []]) {
      patch(root, sheet(true, rows));
      expect(root.kids[1]!.kids[0]).toBe(body);
      expect(body.kids.at(-1)).toBe(toggle);
      expect(html(root)).toBe(html(el('div', {}, ...sheet(true, rows).kids)));
    }
  });

  it('a notice that appears above the list does not cost the list its scroll', () => {
    const root = el('div');
    patch(root, frag(el('div', { class: 'sbody' }, 'rows'), el('p', {}, 'foot')));
    const body = root.kids[0]!;
    body.scrollTop = 300;
    patch(root, frag(el('p', {}, 'Пауза'), el('div', { class: 'sbody' }, 'rows'), el('p', {}, 'foot')));
    expect(root.kids[1]).toBe(body);
    expect(body.scrollTop).toBe(300);
  });

  it('a different key is a different node: another player card starts at the top', () => {
    const root = el('div');
    patch(root, frag(el('section', { 'data-key': 'player-1' }, el('div', { class: 'sbody' }))));
    const first = root.kids[0]!;
    patch(root, frag(el('section', { 'data-key': 'player-2' }, el('div', { class: 'sbody' }))));
    expect(root.kids[0]).not.toBe(first);
    expect(root.kids).toHaveLength(1);
  });

  it('a focused field keeps what is typed; a field left alone takes the new value', () => {
    const root = el('div');
    patch(root, frag(el('input', { value: '' }), el('input', { value: '10' })));
    const [typing, other] = root.kids;
    typing!.value = '25';
    other!.value = '99';
    patch(root, frag(el('input', { value: '' }), el('input', { value: '' })), typing!);
    expect(root.kids[0]).toBe(typing);
    expect(typing!.value).toBe('25');
    expect(other!.value).toBe('');
  });

  it('removes attributes the new markup no longer has', () => {
    const root = el('div');
    patch(root, frag(el('button', { disabled: '', class: 'cta' })));
    patch(root, frag(el('button', { class: 'cta on' })));
    expect(root.kids[0]!.hasAttribute('disabled')).toBe(false);
    expect(root.kids[0]!.getAttribute('class')).toBe('cta on');
  });
});
