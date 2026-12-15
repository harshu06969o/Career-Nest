/**
 * Startup & Cloud PaaS Port-Binding Resilience Tests.
 * Proves the Express/Socket.IO HTTP listener binds immediately on `0.0.0.0:$PORT`
 * regardless of Redis startup latency/timeouts or BullMQ worker failures.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { Redis } from 'ioredis';

import redisClient, {
  disconnectRedisReadPool,
  waitForRedisClientReady,
} from '../src/config/redisClient.js';
import { bullRedis, bullEventsRedis } from '../src/config/bullmq.js';
import { isGoogleOAuthConfigured } from '../src/config/passport.js';
import { parseServerPort, startApplication } from '../src/bootstrap.js';

describe('Cloud PaaS Startup & Redis Resilience', () => {
  before(() => {
    disconnectRedisReadPool();
    redisClient.disconnect(false);
    bullRedis.disconnect(false);
    bullEventsRedis.disconnect(false);
  });

  after(() => {
    disconnectRedisReadPool();
    redisClient.disconnect(false);
    bullRedis.disconnect(false);
    bullEventsRedis.disconnect(false);
  });

  it('parses Render/Node PORT environment variables safely with fallback', () => {
    assert.equal(parseServerPort('10000'), 10000);
    assert.equal(parseServerPort('5000'), 5000);
    assert.equal(parseServerPort('0'), 0);
    assert.equal(parseServerPort(undefined), 5000);
    assert.equal(parseServerPort(''), 5000);
    assert.equal(parseServerPort('not-a-port'), 5000);
    assert.equal(parseServerPort('99999'), 5000);
    assert.equal(parseServerPort('-1'), 5000);
  });

  it('waits cleanly for ioredis ready event and handles already-ready / closed / timeout states', async () => {
    const fakeReadyClient = Object.assign(new EventEmitter(), { status: 'ready' }) as unknown as Redis;
    assert.equal(await waitForRedisClientReady(fakeReadyClient, 200), true);

    const fakeClosedClient = Object.assign(new EventEmitter(), { status: 'close' }) as unknown as Redis;
    assert.equal(await waitForRedisClientReady(fakeClosedClient, 200), false);

    const fakeConnectingClient = Object.assign(new EventEmitter(), {
      status: 'connecting',
    }) as unknown as Redis;
    setTimeout(() => {
      (fakeConnectingClient as unknown as { status: string }).status = 'ready';
      fakeConnectingClient.emit('ready');
    }, 20);
    assert.equal(await waitForRedisClientReady(fakeConnectingClient, 500), true);
    assert.equal(fakeConnectingClient.listenerCount('ready'), 0);

    const fakeStalledClient = Object.assign(new EventEmitter(), {
      status: 'connecting',
    }) as unknown as Redis;
    assert.equal(await waitForRedisClientReady(fakeStalledClient, 60), false);
    assert.equal(fakeStalledClient.listenerCount('ready'), 0);
    assert.equal(fakeStalledClient.listenerCount('close'), 0);
  });

  it('binds HTTP port and serves /api/health even when Redis ping fails with Command timed out', async () => {
    const running = await startApplication({
      port: 0,
      host: '127.0.0.1',
      attachSocketServer: () => undefined,
      startResumeWorker: () => ({ close: async () => undefined }),
      waitForRedisReady: async () => true,
      waitForPoolReady: async () => 1,
      redis: {
        ping: async () => {
          throw new Error('Command timed out');
        },
      },
      disconnectReadPool: () => undefined,
      disconnectPrisma: async () => undefined,
    });

    try {
      const warmup = await running.warmupPromise;
      assert.equal(warmup.ok, false);
      assert.equal(warmup.reason, 'Command timed out');

      const res = await fetch(`http://127.0.0.1:${running.port}/api/health`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { status: string };
      assert.equal(body.status, 'ok');
    } finally {
      await running.shutdown();
    }
  });

  it('binds HTTP port immediately even when Redis readiness stalls and worker init throws', async () => {
    const running = await startApplication({
      port: 0,
      host: '127.0.0.1',
      attachSocketServer: () => undefined,
      startResumeWorker: () => {
        throw new Error('Simulated BullMQ startup failure');
      },
      waitForRedisReady: async () => false,
      waitForPoolReady: async () => 0,
      redis: {
        ping: async () => 'PONG',
      },
      disconnectReadPool: () => undefined,
      disconnectPrisma: async () => undefined,
    });

    try {
      assert.equal(running.resumeWorker, null);
      const warmup = await running.warmupPromise;
      assert.equal(warmup.ok, false);
      assert.equal(warmup.reason, 'not_ready_timeout');

      const res = await fetch(`http://127.0.0.1:${running.port}/api/health`);
      assert.equal(res.status, 200);
    } finally {
      await running.shutdown();
    }
  });

  it('binds before background work and shuts down while Redis is still connecting', { timeout: 3000 }, async () => {
    let server: Server;
    const steps: string[] = [];
    const running = await startApplication({
      host: '127.0.0.1',
      port: 0,
      attachSocketServer: http => { server = http; },
      startResumeWorker: () => {
        if (server.listening) steps.push('worker started');
        return { close: async force => { steps.push(force ? 'worker forced' : 'worker drained'); } };
      },
      waitForRedisReady: () => {
        if (server.listening) steps.push('warmup started');
        return new Promise<boolean>(() => {}); // Simulate a stalled TLS handshake.
      },
      redis: {
        ping: async () => 'PONG',
        quit: async () => { throw new Error('Connection lost'); },
        disconnect: () => { steps.push('redis disconnected'); },
      },
      disconnectReadPool: () => { steps.push('pool closed'); },
      disconnectPrisma: async () => { steps.push('prisma closed'); },
    });

    try {
      const response = await fetch(`http://127.0.0.1:${running.port}/api/health`);
      assert.equal(response.status, 200);
    } finally {
      await running.shutdown();
    }

    assert.equal(running.httpServer.listening, false);
    assert.deepEqual(steps.sort(), [
      'pool closed', 'prisma closed', 'redis disconnected',
      'warmup started', 'worker drained', 'worker started',
    ]);
  });

  it('rejects an occupied port before starting Redis warmup or a worker', async () => {
    const busy = createServer().listen(0, '127.0.0.1');
    await once(busy, 'listening');
    try {
      const address = busy.address();
      assert.ok(address && typeof address === 'object');
      let backgroundStarted = false;
      await assert.rejects(startApplication({
        host: '127.0.0.1',
        port: address.port,
        attachSocketServer: () => undefined,
        startResumeWorker: () => {
          backgroundStarted = true;
          throw new Error('Unexpected worker start');
        },
        waitForRedisReady: async () => {
          backgroundStarted = true;
          return false;
        },
      }), { code: 'EADDRINUSE' });
      assert.equal(backgroundStarted, false);
    } finally {
      busy.close();
    }
  });

  it('completes Redis warmup cleanly once primary Redis and read pool are ready', async () => {
    let pingCalls = 0;
    const running = await startApplication({
      port: 0,
      host: '127.0.0.1',
      attachSocketServer: () => undefined,
      startResumeWorker: () => ({ close: async () => undefined }),
      waitForRedisReady: async () => true,
      waitForPoolReady: async () => 4,
      redis: {
        ping: async () => {
          pingCalls += 1;
          return 'PONG';
        },
      },
      disconnectReadPool: () => undefined,
      disconnectPrisma: async () => undefined,
    });

    try {
      const warmup = await running.warmupPromise;
      assert.deepEqual(warmup, { ok: true, ping: 'PONG', readyPoolCount: 4 });
      assert.equal(pingCalls, 1);

      if (!isGoogleOAuthConfigured) {
        const oauthRes = await fetch(`http://127.0.0.1:${running.port}/api/auth/google`, {
          redirect: 'manual',
        });
        assert.equal(oauthRes.status, 503);
      }
    } finally {
      await running.shutdown();
    }
  });
});
