import type { Kit } from './rules-view.ts';
import type { Item } from './talk.ts';
import { flight, nextSeries, type Series } from './flight.ts';

function burst(node: HTMLElement, item: Item): void {
  const petals = item.id === 'flower' || item.id === 'heart';
  const drink = item.id === 'coffee' || item.id === 'beer';
  const paper = item.id === 'confetti';
  const n = paper ? 18 : 10;
  for (let k = 0; k < n; k++) {
    const bit = document.createElement('i');
    node.append(bit);
    if (item.id === 'heart') bit.textContent = '♥';
    const angle = k * 2 * Math.PI / n;
    const x = Math.cos(angle) * (22 + (k % 3) * 4);
    const y = Math.sin(angle) * 14 - (drink || paper ? 17 : 8);
    const spin = petals || paper ? 290 : 50;
    bit.animate([
      { transform: 'scale(0.4)', opacity: 1 },
      { transform: `translate(${x}px, ${y}px) rotate(${spin / 2}deg)`, opacity: 1, offset: 0.38 },
      { transform: `translate(${x * 1.1}px, ${petals ? y - 14 : 19}px) rotate(${spin}deg)`, opacity: 0 },
    ], { duration: (paper || petals ? 1080 : 510) + k * 16, easing: 'ease-out', fill: 'both' });
  }
}

export function tableThrows(kit: Kit, calm: MediaQueryList) {
  const active = new Set<{ from: string; to: string; pod: HTMLElement; stop(): void }>();
  const marks = new Map<HTMLElement, () => void>();
  const series = new Map<string, Series>();

  function sync(seated: Set<string>) {
    for (const effect of active) {
      const occupant = effect.pod.closest<HTMLElement>('.seat')?.dataset.user;
      if (!seated.has(effect.from) || !seated.has(effect.to) || occupant !== effect.to) effect.stop();
    }
    for (const [key, s] of series) if (!seated.has(s.from) || !seated.has(s.to)) series.delete(key);
  }

  function play(from: string, to: string, a: HTMLElement, b: HTMLElement, item: Item, at: number, mine: boolean, sender: string) {
    const key = JSON.stringify([from, to, !!item.gift]);
    const streak = nextSeries(series.get(key), from, to, at);
    series.set(key, streak);
    const node = document.createElement('div');
    node.setAttribute('aria-hidden', 'true');
    let recoil: Animation | undefined;
    const effect = {
      from, to, pod: b,
      stop() {
        active.delete(effect);
        if (marks.get(b) === effect.stop) marks.delete(b);
        recoil?.cancel();
        node.getAnimations({ subtree: true }).forEach((anim) => anim.cancel());
        node.remove();
      },
    };
    active.add(effect);
    function land() {
      if (!active.has(effect)) return;
      if (b.closest<HTMLElement>('.seat')?.dataset.user !== to) return effect.stop();
      // Keep just the latest mark on each avatar, below the hole cards.
      marks.get(b)?.();
      marks.set(b, effect.stop);
      node.className = `splash ${item.id}`;
      node.style.setProperty('--a', item.splash[0]);
      node.style.setProperty('--b', item.splash[1]);
      node.innerHTML = `<b></b><span>${item.glyph}</span>${streak.count > 1 ? `<em>×${streak.count}</em>` : ''}`;
      if (item.gift) {
        node.classList.add('present');
        const label = document.createElement('small');
        label.textContent = sender + ' · ' + item.name;
        node.append(label);
        node.removeAttribute('aria-hidden');
        node.setAttribute('role', 'status');
      }
      b.append(node);
      kit.sounds.splat(item.id);
      if (!calm.matches) {
        if (item.gift) {
          burst(node, item);
          node.querySelector('span')!.animate([{ scale: '0.5' }, { scale: '1.2' }, { scale: '1' }], 390);
        } else {
          if (mine) kit.buzz.felt('heavy');
          recoil = b.querySelector('.ava')?.animate([
            { transform: 'none' }, { transform: 'rotate(-10deg) scale(.85)' },
            { transform: 'rotate(6deg) scale(1.05)' }, { transform: 'none' },
          ], 290);
          const bounce = item.id === 'fish' || item.id === 'slipper';
          node.querySelector('span')!.animate([
            { transform: 'scale(1.25, .65)' },
            { transform: bounce ? 'translate(-11px,-23px) rotate(-45deg)' : 'scale(1.05)' },
            { transform: 'none' },
          ], { duration: bounce ? 460 : 260, easing: 'ease-out' });
          burst(node, item);
        }
      }
      const mark = node.animate([{ opacity: 1 }, { opacity: 1, offset: 0.78 }, { opacity: 0 }], item.gift ? 4200 : 2050);
      mark.onfinish = effect.stop;
    }
    if (calm.matches) return land();
    const rect = kit.felt.getBoundingClientRect();
    const centre = (pod: HTMLElement) => {
      const r = pod.getBoundingClientRect();
      return { x: r.left + r.width / 2 - rect.left, y: r.top + r.height / 2 - rect.top };
    };
    const { frames, duration } = flight(centre(a), centre(b), rect.width, rect.height);
    node.className = item.gift ? 'missile gift-flight' : 'missile';
    node.innerHTML = `<span>${item.glyph}</span>`;
    kit.felt.append(node);
    kit.sounds.whoosh();
    node.animate(frames.map(({ transform }) => ({ transform })), { duration, easing: 'cubic-bezier(.35,.1,.55,1)' }).onfinish = land;
  }
  return { play, sync };
}
