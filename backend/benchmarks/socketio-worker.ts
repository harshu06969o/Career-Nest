/**
 * Multi-process child worker for Part 2.4 (2,000 Socket.IO connections across 4 child processes).
 * Tracks every `chat:peer_typing` broadcast received by ALL 500 clients in this process so
 * exact delivery completeness across all 2,000 recipients can be proven without estimation.
 */

import { io as ClientSocket, type Socket as ClientSocketType } from 'socket.io-client';
import jwt from 'jsonwebtoken';

interface WorkerConfig {
  port: number;
  jwtSecret: string;
  startIndex: number;
  count: number;
  roomId: string;
}

const config = JSON.parse(process.argv[2]!) as WorkerConfig;
const clients: ClientSocketType[] = [];
let unexpectedDisconnects = 0;
let peerTypingEventsReceived = 0;

async function start() {
  const BATCH = 100;
  let failed = 0;
  const handshakeMs: number[] = [];
  let shuttingDown = false;

  for (let b = 0; b < config.count; b += BATCH) {
    const batchSize = Math.min(BATCH, config.count - b);
    await Promise.all(
      Array.from({ length: batchSize }, (_, i) => {
        const idx = config.startIndex + b + i;
        const userId = `load-user-${idx}`;
        const token = jwt.sign({ userId, role: 'STUDENT' }, config.jwtSecret);

        return new Promise<void>((resolve) => {
          const t0 = performance.now();
          const client = ClientSocket(`http://127.0.0.1:${config.port}`, {
            transports: ['websocket'],
            auth: { token },
            forceNew: true,
            timeout: 8000,
          });

          client.on('connect', () => {
            handshakeMs.push(performance.now() - t0);
            client.on('chat:peer_typing', () => {
              peerTypingEventsReceived++;
            });
            client.on('disconnect', () => {
              if (!shuttingDown) unexpectedDisconnects++;
            });
            client.emit('chat:join', { conversationId: config.roomId }, () => {
              clients.push(client);
              resolve();
            });
          });

          client.on('connect_error', () => {
            failed++;
            resolve();
          });
        });
      }),
    );
  }

  process.send?.({
    type: 'ready',
    connected: clients.filter((c) => c.connected).length,
    failed,
    handshakeMs,
  });

  process.on('message', (msg: { type: string }) => {
    if (msg.type === 'collect-stats') {
      process.send?.({
        type: 'stats',
        stillConnected: clients.filter((c) => c.connected).length,
        unexpectedDisconnects,
        peerTypingEventsReceived,
      });
    } else if (msg.type === 'shutdown') {
      shuttingDown = true;
      for (const c of clients) c.disconnect();
      process.exit(0);
    }
  });
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
