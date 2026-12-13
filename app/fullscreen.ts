/** Keep the two headers in sync even when Esc or the host changes the window. */
export function setupFullscreen(tg?: TelegramWebApp): void {
  const page = document.documentElement;
  const buttons = document.querySelectorAll<HTMLButtonElement>('[data-fullscreen]');
  let native = !!(tg?.isVersionAtLeast?.('8.0') && tg.requestFullscreen && tg.exitFullscreen);
  let browser = !!document.fullscreenEnabled;

  function sync() {
    const active = native ? tg!.isFullscreen : !!document.fullscreenElement;
    const label = active ? 'Выйти из полного экрана' : 'На весь экран';
    for (const button of buttons) {
      button.hidden = !native && !browser;
      button.title = label;
      button.setAttribute('aria-label', label);
      button.innerHTML = `<svg aria-hidden="true"><use href="#i-${active ? 'shrink' : 'expand'}"/></svg>`;
    }
    const inset = (tg?.safeAreaInset?.top ?? 0) + (tg?.contentSafeAreaInset?.top ?? 0);
    page.style.setProperty('--host-top', native && active ? (inset || 48) + 'px' : '0px');
  }

  function failed() {
    if (native && !tg?.isFullscreen) native = false;
    else if (!document.fullscreenElement && !native) browser = false;
    sync();
  }

  async function toggle() {
    try {
      if (native) {
        if (tg!.isFullscreen) tg!.exitFullscreen!();
        else tg!.requestFullscreen!();
      } else if (document.fullscreenElement) await document.exitFullscreen();
      else await page.requestFullscreen();
    } catch {
      failed();
    }
  }

  for (const button of buttons) button.addEventListener('click', toggle);
  document.addEventListener('fullscreenchange', sync);
  if (native) {
    tg!.onEvent?.('fullscreenChanged', sync);
    tg!.onEvent?.('fullscreenFailed', failed);
    tg!.onEvent?.('contentSafeAreaChanged', sync);
    tg!.onEvent?.('safeAreaChanged', sync);
  }
  sync();
}
