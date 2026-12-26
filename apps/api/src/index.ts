import { ErrorCodes, generateId, type NotifyQueueMessage } from '@docat/shared';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AppEnv, Env } from './env.js';
import { handleNotifyQueue } from './jobs/consumer.js';
import { runDailyGarbageCollection } from './jobs/gc.js';
import { runScheduledReminders } from './jobs/scheduler.js';
import { runScheduledSubscriptions } from './jobs/subscription-scheduler.js';
import { fail, handleAppError, ok } from './lib/response.js';
import { adminRoutes } from './routes/admin.js';
import { assetRoutes } from './routes/assets.js';
import { authRoutes } from './routes/auth.js';
import { calendarRoutes } from './routes/calendar.js';
import { channelRoutes } from './routes/channels.js';
import { documentRoutes } from './routes/documents.js';
import { publishRoutes } from './routes/publish.js';
import { reminderRoutes } from './routes/reminders.js';
import { searchRoutes } from './routes/search.js';
import { subscriptionRoutes } from './routes/subscriptions.js';
import { deviceRoutes, syncRoutes } from './routes/sync.js';

export function createApiApp() {
  const app = new Hono<AppEnv>();

  // Request ID & structured access logging
  app.use('*', async (c, next) => {
    const reqId = c.req.header('X-Request-Id') || `req_${generateId()}`;
    c.set('requestId', reqId);
    c.header('X-Request-Id', reqId);
    await next();
  });

  // CORS (supports Web cookies + Native App Bearer headers)
  app.use('/api/*', async (c, next) => {
    const allowedOrigin = c.env.CORS_ORIGIN || c.env.APP_BASE_URL || 'http://localhost:5173';
    const mw = cors({
      origin: (origin) => {
        if (!origin) return allowedOrigin;
        if (origin === allowedOrigin || c.env.ENVIRONMENT !== 'prod') return origin;
        return allowedOrigin;
      },
      credentials: true,
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'X-Client-Type', 'X-Device-Id', 'X-Request-Id'],
      maxAge: 86400,
    });
    return mw(c, next);
  });

  // Global error & 404 handlers
  app.onError((err, c) => handleAppError(err, c));
  app.notFound((c) => fail(c, 404, ErrorCodes.NOT_FOUND, '接口路径不存在'));

  // Healthcheck
  app.get('/api/health', (c) =>
    ok(c, {
      service: 'docat-api',
      environment: c.env.ENVIRONMENT || 'dev',
      timestamp: Date.now(),
    }),
  );

  // Domain API Routes
  app.route('/api/v1/auth', authRoutes);
  app.route('/api/v1/admin', adminRoutes);
  app.route('/api/v1/documents', documentRoutes);
  app.route('/api/v1/documents', publishRoutes);
  app.route('/api/v1/assets', assetRoutes);
  app.route('/api/v1/search', searchRoutes);
  app.route('/api/v1/channels', channelRoutes);
  app.route('/api/v1/reminders', reminderRoutes);
  app.route('/api/v1/subscriptions', subscriptionRoutes);
  app.route('/api/v1/calendar', calendarRoutes);
  app.route('/api/v1/sync', syncRoutes);
  app.route('/api/v1/devices', deviceRoutes);

  return app;
}

const app = createApiApp();

export default {
  fetch: app.fetch,

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    const nowMs = controller.scheduledTime || Date.now();
    const utcDate = new Date(nowMs);
    const shouldRunDailyGc = utcDate.getUTCHours() === 3 && utcDate.getUTCMinutes() === 0;

    ctx.waitUntil(
      Promise.all([
        runScheduledReminders(env, nowMs),
        runScheduledSubscriptions(env, nowMs),
        shouldRunDailyGc ? runDailyGarbageCollection(env, nowMs) : Promise.resolve(null),
      ]).then(([remSummary, subSummary, gcSummary]) => {
        console.info(
          '[Docat Cron]',
          JSON.stringify({
            reminders: remSummary,
            subscriptions: subSummary,
            ...(gcSummary ? { gc: gcSummary } : {}),
          }),
        );
      }),
    );
  },

  async queue(batch: MessageBatch<NotifyQueueMessage>, env: Env) {
    await handleNotifyQueue(batch, env);
  },
} satisfies ExportedHandler<Env, NotifyQueueMessage>;
