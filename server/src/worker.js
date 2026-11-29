// Cloudflare Workers runtime for the relay core.
//
// One Durable Object instance ("main") holds every station's WebSocket and
// all relay state. WebSockets use the hibernation API, so the object can be
// evicted between calls while stations stay connected; the station's
// keep-alive pings are answered by Cloudflare without waking it.
//
// Secrets (set with `npx wrangler secret put NAME`): IAR_KEY, ADMIN_KEY

import { DurableObject } from 'cloudflare:workers';
import { Relay, PING, PONG } from './relay.js';

export default {
  async fetch(request, env) {
    const stub = env.RELAY.get(env.RELAY.idFromName('main'));
    return stub.fetch(request);
  },
};

export class RelayObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    this.ctx.blockConcurrencyWhile(async () => {
      const entries = await this.ctx.storage.list();
      const storage = {
        // Durable Object writes are confirmed before any response leaves
        // the object (output gates), so these need not be awaited.
        put: (k, v) => void this.ctx.storage.put(k, v),
        delete: (k) => void this.ctx.storage.delete(k),
        listRaw: async () => [...(await this.ctx.storage.list({ prefix: 'raw:' })).values()],
        clearRaw: async () => {
          const keys = [...(await this.ctx.storage.list({ prefix: 'raw:' })).keys()];
          for (let i = 0; i < keys.length; i += 128) await this.ctx.storage.delete(keys.slice(i, i + 128));
          return keys.length;
        },
      };
      const sockets = {
        send: (id, text) => this.ctx.getWebSockets(id).forEach((ws) => ws.send(text)),
        count: (id) => this.ctx.getWebSockets(id).length,
        lastSeen: (id) => {
          let last = 0;
          for (const ws of this.ctx.getWebSockets(id)) {
            const a = ws.deserializeAttachment() || {};
            const t = Math.max(this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() || 0, a.lastMessage || 0, a.connectedAt || 0);
            last = Math.max(last, t);
          }
          return last ? new Date(last).toISOString() : null;
        },
        close: (id) => this.ctx.getWebSockets(id).forEach((ws) => ws.close(4001, 'station token changed or removed')),
      };
      this.relay = new Relay({
        entries,
        storage,
        sockets,
        iarKey: this.env.IAR_KEY,
        adminKey: this.env.ADMIN_KEY,
        replayWindowMinutes: Number(this.env.REPLAY_WINDOW_MINUTES || 15),
      });
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      const token = url.searchParams.get('token') || (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      const station = this.relay.stationByToken(token);
      if (!station) return new Response('unauthorized', { status: 401 });
      const { 0: client, 1: server } = new WebSocketPair();
      this.ctx.acceptWebSocket(server, [station.id]);
      server.serializeAttachment({ connectedAt: Date.now() });
      return new Response(null, { status: 101, webSocket: client });
    }
    return this.relay.fetch(request);
  }

  async webSocketMessage(ws, message) {
    const [id] = this.ctx.getTags(ws);
    const a = ws.deserializeAttachment() || {};
    ws.serializeAttachment({ ...a, lastMessage: Date.now() });
    this.relay.onSocketMessage(id, (t) => ws.send(t), typeof message === 'string' ? message : new TextDecoder().decode(message));
  }

  async webSocketClose(ws, code) {
    try {
      ws.close(code === 1005 ? 1000 : code, 'closed');
    } catch {
      /* already closed */
    }
  }

  async webSocketError() {}
}
