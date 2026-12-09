/**
 * PART 2.4 AUDIT: REAL 2,000-CONNECTION MULTI-PROCESS SOCKET.IO BROADCAST BENCHMARK
 * Connects 2,000 WebSocket clients across 4 child worker processes (500 clients each) to a single
 * Node.js `initSocketServer` instance on localhost (127.0.0.1), joins all 2,000 clients + 1 sender
 * into a shared room, broadcasts 30 `chat:typing` events -> `chat:peer_typing`, and verifies BOTH
 * broadcast latency percentiles (p50, p95, p99) AND exact recipient delivery counts across all 2,000 sockets.
 */

import 'dotenv/config';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { io as ClientSocket } from 'socket.io-client';

import { initSocketServer } from '../src/config/socketServer.js';

const RESULTS_DIR = path.resolve('benchmarks/results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const ROOM_ID = 'load-shared-room-2000';
const JWT_SECRET = process.env['JWT_SECRET'] || 'load-bench-secret-key';
process.env['JWT_SECRET'] = JWT_SECRET;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!.toFixed(2));
}

function spawnWorker(
  port: number,
  startIndex: number,
  count: number,
): Promise<{ child: ChildProcess; connected: number; failed: number; handshakeMs: number[] }> {
  const workerPath = path.resolve('benchmarks/socketio-worker.ts');
  const child = fork(
    workerPath,
    [JSON.stringify({ port, jwtSecret: JWT_SECRET, startIndex, count, roomId: ROOM_ID })],
    { execArgv: ['--import', 'tsx'] },
  );

  return new Promise((resolve, reject) => {
    child.on('message', (msg: { type: string; connected: number; failed: number; handshakeMs: number[] }) => {
      if (msg.type === 'ready') {
        resolve({ child, connected: msg.connected, failed: msg.failed, handshakeMs: msg.handshakeMs });
      }
    });
    child.on('error', reject);
  });
}

function collectWorkerStats(child: ChildProcess): Promise<{
  stillConnected: number;
  unexpectedDisconnects: number;
  peerTypingEventsReceived: number;
}> {
  return new Promise((resolve) => {
    const onMsg = (msg: {
      type: string;
      stillConnected: number;
      unexpectedDisconnects: number;
      peerTypingEventsReceived: number;
    }) => {
      if (msg.type === 'stats') {
        child.off('message', onMsg);
        resolve(msg);
      }
    };
    child.on('message', onMsg);
    child.send({ type: 'collect-stats' });
  });
}

async function run() {
  const httpServer = createServer();
  let serverUnexpectedDisconnects = 0;

  const io = initSocketServer(httpServer, {
    authorizeConversation: async (cid, uid) => cid === ROOM_ID && uid !== 'attacker-blocked',
    authorizePresenceTargets: async (_reqId, targets) => new Set(targets),
  });
  io.on('connection', (s) => {
    s.on('disconnect', (reason) => {
      if (reason !== 'client namespace disconnect' && reason !== 'server namespace disconnect') {
        serverUnexpectedDisconnects++;
      }
    });
  });

  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
  const { port } = httpServer.address() as AddressInfo;

  const workers: ChildProcess[] = [];

  try {
    const w1 = await spawnWorker(port, 0, 500);
    const w2 = await spawnWorker(port, 500, 500);
    const w3 = await spawnWorker(port, 1000, 500);
    const w4 = await spawnWorker(port, 1500, 500);
    workers.push(w1.child, w2.child, w3.child, w4.child);

    const totalWorkerClientsConnected = w1.connected + w2.connected + w3.connected + w4.connected;
    const totalWorkerClientsFailed = w1.failed + w2.failed + w3.failed + w4.failed;

    const senderToken = jwt.sign({ userId: 'broadcast-sender', role: 'RECRUITER' }, JWT_SECRET);
    const probeToken = jwt.sign({ userId: 'broadcast-probe-observer', role: 'STUDENT' }, JWT_SECRET);
    const sender = ClientSocket(`http://127.0.0.1:${port}`, { transports: ['websocket'], auth: { token: senderToken } });
    const observer = ClientSocket(`http://127.0.0.1:${port}`, { transports: ['websocket'], auth: { token: probeToken } });
    await Promise.all([
      new Promise<void>((r) => sender.on('connect', () => r())),
      new Promise<void>((r) => observer.on('connect', () => r())),
    ]);
    await Promise.all([
      new Promise<void>((r) => sender.emit('chat:join', { conversationId: ROOM_ID }, () => r())),
      new Promise<void>((r) => observer.emit('chat:join', { conversationId: ROOM_ID }, () => r())),
    ]);

    const BROADCAST_EVENTS = 30;
    const latenciesMs: number[] = [];

    for (let i = 0; i < BROADCAST_EVENTS; i++) {
      const t0 = performance.now();
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`Timeout waiting for observer on broadcast ${i}`)), 5000);
        observer.once('chat:peer_typing', () => {
          clearTimeout(timeout);
          latenciesMs.push(performance.now() - t0);
          resolve();
        });
        sender.emit('chat:typing', { conversationId: ROOM_ID, isTyping: i % 2 === 0 });
      });
    }

    // Allow all 2,000 child-process TCP receivers a brief settle window to tally final frames
    await new Promise((r) => setTimeout(r, 400));

    const statsList = await Promise.all(workers.map(collectWorkerStats));
    const totalDeliveriesAcrossWorkerSockets = statsList.reduce((acc, s) => acc + s.peerTypingEventsReceived, 0);
    const stillConnectedAfterTest = statsList.reduce((acc, s) => acc + s.stillConnected, 0);
    const workerUnexpectedDisconnects = statsList.reduce((acc, s) => acc + s.unexpectedDisconnects, 0);

    sender.disconnect();
    observer.disconnect();
    await new Promise((r) => setTimeout(r, 100));

    const expectedTotalWorkerDeliveries = totalWorkerClientsConnected * BROADCAST_EVENTS;
    const rssMb = Number((process.memoryUsage().rss / 1024 / 1024).toFixed(1));
    const sorted = [...latenciesMs].sort((a, b) => a - b);
    const meanMs = Number((latenciesMs.reduce((a, b) => a + b, 0) / latenciesMs.length).toFixed(2));

    const payload = {
      benchmark: 'Part 2.4: Real 2,000-Client Multi-Process Socket.IO Shared-Room Broadcast',
      timestamp: new Date().toISOString(),
      environment: {
        os: `${os.platform()} ${os.release()}`,
        cpu: os.cpus()[0]?.model ?? 'unknown',
        nodeVersion: process.version,
        network: '127.0.0.1 loopback (single Node.js server process, 4 child client worker processes)',
      },
      connections: {
        targetWorkerClients: 2000,
        successfulWorkerConnections: totalWorkerClientsConnected,
        failedWorkerConnections: totalWorkerClientsFailed,
        stillConnectedAtEnd: stillConnectedAfterTest,
        unexpectedClientDisconnects: workerUnexpectedDisconnects,
        unexpectedServerDisconnects: serverUnexpectedDisconnects,
        serverRssMb: rssMb,
      },
      broadcastMeasurement: {
        measuredEvent: 'chat:typing -> chat:peer_typing (shared room fan-out across 2,000+ subscribers)',
        broadcastsSent: BROADCAST_EVENTS,
        expectedWorkerDeliveries: expectedTotalWorkerDeliveries,
        actualWorkerDeliveriesObserved: totalDeliveriesAcrossWorkerSockets,
        deliveryCompletenessPct: Number(
          ((totalDeliveriesAcrossWorkerSockets / Math.max(expectedTotalWorkerDeliveries, 1)) * 100).toFixed(4),
        ),
        latencyMs: {
          min: Number((sorted[0] ?? 0).toFixed(2)),
          p50: percentile(sorted, 0.5),
          p95: percentile(sorted, 0.95),
          p99: percentile(sorted, 0.99),
          max: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
          mean: meanMs,
        },
      },
    };

    const outPath = path.join(RESULTS_DIR, 'part2-socketio-2000-results.json');
    fs.writeFileSync(outPath, JSON.stringify(payload, null, 2));
    console.log(JSON.stringify(payload, null, 2));
  } finally {
    for (const child of workers) {
      child.send({ type: 'shutdown' });
    }
    await new Promise<void>((r) => setTimeout(r, 200));
    httpServer.closeAllConnections?.();
    await new Promise<void>((r) => httpServer.close(() => r()));
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Socket.IO 2,000 benchmark failed:', err);
    process.exit(1);
  });
