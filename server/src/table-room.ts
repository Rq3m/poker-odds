import { DurableObject } from 'cloudflare:workers';
import { authenticate } from './auth.ts';
import { GameError } from './errors.ts';
import { CryptoRandom } from './random.ts';
import { errorMessage, parseMessage, Room, type Peer } from './room.ts';
import { createTable, MAX_SEATS, type TableState } from './table.ts';
import type { TournamentConfig } from './tournament.ts';

export interface Env {
  TABLES: DurableObjectNamespace<TableRoom>;
  BOT_TOKEN?: string;
  DEV_AUTH?: string;
}

export interface TableInfo {
  id: string;
  mode: 'cash' | 'tournament';
  smallBlind: number;
  bigBlind: number;
  seated: number;
  maxSeats: number;
  tournament: { status: 'registering' | 'running' | 'finished'; startingStack: number; entrants: number } | null;
}

interface Attachment {
  userId?: string;
}

const KEY = 'table';

export class TableRoom extends DurableObject<Env> {
  private room: Room | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
    ctx.blockConcurrencyWhile(async () => {
      const state = await ctx.storage.get<TableState>(KEY);
      if (state) this.room = this.open(state);
    });
  }

  private open(state: TableState): Room {
    return new Room(state, new CryptoRandom());
  }

  async create(init: {
    id: string;
    creatorId: string;
    creatorName: string;
    smallBlind: number;
    bigBlind: number;
    tournament?: TournamentConfig;
  }) {
    if (this.room) throw new Error('table exists');
    this.room = this.open(createTable({ ...init, now: Date.now() }));
    await this.ctx.storage.put(KEY, this.room.state);
  }

  async info(): Promise<TableInfo | null> {
    const s = this.room?.state;
    if (!s) return null;
    const t = s.tournament;
    return {
      id: s.id,
      mode: t ? 'tournament' : 'cash',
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
      await this.commit();
      return;
    }

    const error = room.command(att.userId, data, now);
    if (error) {
      ws.send(errorMessage(error));
      return;
    }
    await this.commit();
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {}
    this.broadcast(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.broadcast(ws);
  }

  async alarm(): Promise<void> {
    if (!this.room) return;
    this.room.tick(Date.now());
    await this.commit();
  }

  private peers(except?: WebSocket): Peer[] {
    const peers: Peer[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      const userId = (ws.deserializeAttachment() as Attachment | null)?.userId;
      if (!userId) continue;
      peers.push({
        userId,
        send: (text) => {
          try {
            ws.send(text);
          } catch {}
        },
      });
    }
    return peers;
  }

  private broadcast(except?: WebSocket): void {
    this.room?.broadcast(this.peers(except));
  }

  private async commit(): Promise<void> {
    const room = this.room!;
    await this.ctx.storage.put(KEY, room.state);
    const wake = room.table.nextWake();
    if (wake === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(wake);
    this.broadcast();
  }
}
