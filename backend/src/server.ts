import { pathToFileURL } from 'node:url';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { AuthService } from './auth/authService.js';
import { MemoryStore, PostgresStore, type BackendStore } from './db/store.js';
import { RoomManager } from './multiplayer/RoomManager.js';
import { registerApiRoutes } from './routes/api.js';

export interface BuildServerOptions {
  store?: BackendStore;
  jwtSecret?: string;
  supabaseJwtSecret?: string | null;
  logger?: boolean;
}

export interface AshlokServerContext {
  app: FastifyInstance;
  store: BackendStore;
  roomManager: RoomManager;
  authService: AuthService;
}

export async function buildServer(opts: BuildServerOptions = {}): Promise<AshlokServerContext> {
  const app = Fastify({ logger: opts.logger ?? true });
  const corsOrigin = process.env.CORS_ORIGIN || true;

  await app.register(cors, { origin: corsOrigin, credentials: true });
  await app.register(websocket);

  let store: BackendStore;
  if (opts.store) {
    store = opts.store;
  } else if (process.env.DATABASE_URL && process.env.ASHLOK_USE_MEMORY_DB !== '1') {
    store = new PostgresStore(process.env.DATABASE_URL);
  } else {
    store = new MemoryStore();
  }
  await store.init();

  const authService = new AuthService({
    jwtSecret: opts.jwtSecret,
    supabaseJwtSecret: opts.supabaseJwtSecret,
  });

  const roomManager = new RoomManager(store, authService);

  registerApiRoutes(app, store, authService);

  app.get('/ws', { websocket: true }, (socket) => {
    roomManager.handleConnection(socket);
  });

  app.addHook('onClose', async () => {
    roomManager.closeAll();
    await store.close();
  });

  return { app, store, roomManager, authService };
}

async function main(): Promise<void> {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  const ctx = await buildServer();
  await ctx.app.listen({ port, host });
  ctx.app.log.info(`Ashlok Chess server listening on http://${host}:${port}`);
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  void main();
}
