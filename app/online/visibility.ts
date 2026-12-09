import { Presence } from './presence.ts';

export function watchPresence(report: (on: boolean) => void): Presence {
  const p = new Presence();
  const tell = (on: boolean | null) => on !== null && report(on);
  p.set('page', document.visibilityState === 'visible');
  document.addEventListener('visibilitychange', () => tell(p.set('page', document.visibilityState === 'visible')));
  const tg = window.Telegram?.WebApp;
  tg?.onEvent?.('activated', () => tell(p.set('app', true)));
  tg?.onEvent?.('deactivated', () => tell(p.set('app', false)));
  return p;
}
