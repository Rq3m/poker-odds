import { DurableObject } from 'cloudflare:workers';
import { authenticate } from './auth.ts';
import { GameError } from './errors.ts';
import { ledgerOf, type Ledger } from './memory/ledger.ts';
import { Recorder } from './memory/recorder.ts';
import { plant, type TableSeed } from './memory/reopen.ts';
import { sendTurnNotice } from './notify.ts';
import { CryptoRandom } from './random.ts';
import { errorMessage, parseMessage, Room, type Message, type Peer } from './room.ts';
import { createTable, MAX_SEATS, restore, type TableState } from './table.ts';
import type { TournamentConfig } from './tournament.ts';
import type { Variant } from '../../src/engine/variants.ts';

export interface Env {
  TABLES: DurableObjectNamespace<TableRoom>;
  LEDGER: DurableObjectNamespace<Ledger>;
  BOT_TOKEN?: string;
  BOT_NAME?: string;
  DEV_AUTH?: string;
}

export interface TableInfo {
  id: string;
  mode: 'cash' | 'tournament';
  variant: Variant;
  smallBlind: number;
  bigBlind: number;
  seated: number;
  maxSeats: number;
  tournament: { status: 'registering' | 'running' | 'finished'; startingStack: number; entrants: number } | null;
}

interface Attachment {
  userId?: string;
  hidden?: boolean;
}

const KEY = 'table';

export class TableRoom extends DurableObject<Env> {
  private room: Room | null = null;
  private recorder: Recorder | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
    ctx.blockConcurrencyWhile(async () => {
      const state = await ctx.storage.get<TableState>(KEY);
      if (state) this.room = this.open(restore(state));
    });
  }

  private open(state: TableState): Room {
    this.recorder = new Recorder(
      async (entry) => ledgerOf(this.env).write(entry),
      (work) => this.ctx.waitUntil(work),
      state,
    );
    return new Room(state, new CryptoRandom());
  }

  async create(init: {
    id: string;
    creatorId: string;
    creatorName: string;
    variant: Variant;
    smallBlind: number;
    bigBlind: number;
    tournament?: TournamentConfig;
    seed?: TableSeed;
  }) {
    if (this.room) throw new Error('table exists');
    this.room = this.open(createTable({ ...init, now: Date.now() }));
    if (init.seed) plant(this.room.table, init.seed);
    await this.ctx.storage.put(KEY, this.room.state);
    this.recorder!.opened(this.room.state);
  }

  async info(): Promise<TableInfo | null> {
    const s = this.room?.state;
    if (!s) return null;
    const t = s.tournament;
    return {
      id: s.id,
      mode: t ? 'tournament' : 'cash',
      variant: s.variant,
      smallBlind: s.smallBlind,
      bigBlind: s.bigBlind,
      seated: s.seats.filter(Boolean).length,
      maxSeats: MAX_SEATS,
      tournament: t
        ? {
            status: t.status,
            startingStack: t.config.startingStack,
            entrants: t.status === 'registering' ? s.seats.filter(Boolean).length : t.entrants.length,
          }
        : null,
    };
  }

  async fetch(request: Request): Promise<Response> {
    if (!this.room) return new Response('table not found', { status: 404 });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('expected websocket', { status: 426 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({} satisfies Attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const room = this.room;
    if (!room) return;
    const att = (ws.deserializeAttachment() ?? {}) as Attachment;
    const now = Date.now();

    if (!att.userId) {
      let initData: unknown;
      try {
        initData = parseMessage(data).initData;
      } catch (e) {
        if (!(e instanceof GameError)) throw e;
      }
      const user = await authenticate(initData, this.env, now);
      if (!user) {
        ws.send(errorMessage('unauthorized'));
        ws.close(4001, 'unauthorized');
        return;
      }
      try {
        room.table.join(user.id, user.name, user.photo);
      } catch (e) {
        if (!(e instanceof GameError)) throw e;
        ws.send(errorMessage(e.code));
        ws.close(4003, e.code);
        return;
      }
      ws.serializeAttachment({ userId: user.id } satisfies Attachment);
      ws.send(JSON.stringify({ t: 'welcome', userId: user.id, name: user.name }));
      room.touch();
      await this.commit(now);
      ws.send(room.chatLog());
      return;
    }

    let msg: Message;
    try {
      msg = parseMessage(data);
    } catch (e) {
      if (!(e instanceof GameError)) throw e;
      ws.send(errorMessage(e.code));
      return;
    }
    if (msg.t === 'visible') {
      if (typeof msg.on !== 'boolean') {
        ws.send(errorMessage('bad_value'));
        return;
      }
      ws.serializeAttachment({ ...att, hidden: !msg.on } satisfies Attachment);
      await this.commit(now);
      return;
    }
    const error = room.exec(att.userId, msg, now, this.presence().online);
    if (error) {
      ws.send(errorMessage(error));
      return;
    }
    await this.commit(now);
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {}
    await this.gone(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.gone(ws);
  }

  async alarm(): Promise<void> {
    if (!this.room) return;
    const now = Date.now();
    this.room.tick(now, this.presence().online);
    await this.commit(now);
  }

  private async gone(ws: WebSocket): Promise<void> {
    if (!this.room) return;
    this.room.touch();
    await this.commit(Date.now(), ws);
  }

  private connections(except?: WebSocket): { ws: WebSocket; userId: string; hidden: boolean }[] {
    const out = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      const att = ws.deserializeAttachment() as Attachment | null;
      if (att?.userId) out.push({ ws, userId: att.userId, hidden: !!att.hidden });
    }
    return out;
  }

  private presence(except?: WebSocket): { online: Set<string>; visible: Set<string> } {
    const all = this.connections(except);
    return {
      online: new Set(all.map((c) => c.userId)),
      visible: new Set(all.filter((c) => !c.hidden).map((c) => c.userId)),
    };
  }

  private peers(except?: WebSocket): Peer[] {
    return this.connections(except).map(({ ws, userId }) => ({
      userId,
      send: (text) => {
        try {
          ws.send(text);
        } catch {}
      },
    }));
  }

  private async commit(now: number, except?: WebSocket): Promise<void> {
    const room = this.room!;
    const notice = room.table.turnNotice(this.presence(except).visible, now);
    await this.ctx.storage.put(KEY, room.state);
    const wake = room.table.nextWake(now);
    if (wake === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(wake);
    room.flush(this.peers(except));
    for (const id of room.kicked.splice(0)) {
      for (const c of this.connections()) if (c.userId === id) c.ws.close(4002, 'kicked');
    }
    if (notice) this.ctx.waitUntil(this.notify(notice));
    this.recorder!.collect(room.table, now);
  }

  private async notify(userId: string): Promise<void> {
    const { BOT_TOKEN: token, BOT_NAME: bot } = this.env;
    if (!token || !bot) return;
    const s = this.room!.state;
    const result = await sendTurnNotice(fetch, token, bot, {
      userId,
      tableId: s.id,
      smallBlind: s.smallBlind,
      bigBlind: s.bigBlind,
    });
    if (result === 'failed') console.warn(`turn notice to ${userId} failed`);
  }
}
