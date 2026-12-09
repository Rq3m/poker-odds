/**
 * Whether the Mini App is in front, from two sources: the page's visibility and Telegram's own
 * `activated` / `deactivated` (Telegram can hide the app without the page noticing). The server
 * messages a player «Твой ход» only while no socket reports being in front.
 */
export class Presence {
  private page = true;
  private app = true;
  private told: boolean | null = null;

  get visible(): boolean {
    return this.page && this.app;
  }

  /** Records a change; returns the value to report when it differs from the last one reported. */
  set(source: 'page' | 'app', on: boolean): boolean | null {
    if (source === 'page') this.page = on;
    else this.app = on;
    return this.visible === this.told ? null : (this.told = this.visible);
  }

  /** A new socket starts out counted as visible. */
  reconnected(): boolean | null {
    this.told = true;
    return this.visible ? null : (this.told = false);
  }
}
