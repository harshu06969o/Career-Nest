/** Local HTTP checks for password timing, admin boundaries and single-use OAuth codes. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import bcrypt from 'bcryptjs';
import express from 'express';
import jwt from 'jsonwebtoken';
import prisma from '../src/config/prismaClient.js';
import redis from '../src/config/redisClient.js';
import { googleCallback } from '../src/controllers/auth.controller.js';
import auth from '../src/routes/auth.routes.js';

describe('Authentication and OAuth exchange', () => {
  const secret = 'offline-auth-tests';
  const app = express();
  app.use(express.json());
  app.use('/auth', auth);
  app.get('/callback', (req, res) => {
    req.user = { userId: 'student1', email: 'test@example.invalid', role: 'STUDENT', isNew: true };
    return googleCallback(req, res);
  });
  const server = app.listen(0, '127.0.0.1');
  let url: string;

  before(async () => {
    redis.disconnect(false);
    process.env['JWT_SECRET'] = secret;
    process.env['ADMIN_SECRET'] = 'test-only-admin-secret';
    process.env['FRONTEND_URL'] = 'http://localhost:5173';
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    url = `http://127.0.0.1:${address.port}`;
  });
  after(() => { server.close(); });

  function post(path: string, body: object) {
    const token = jwt.sign({ userId: 'student1', role: 'STUDENT' }, secret);
    return fetch(url + '/auth/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  }

  it('blocks admin registration without the secret and never allows ADMIN through role setup', async () => {
    const body = { email: 'test@example.invalid', password: 'test-only', role: 'ADMIN' };
    assert.equal((await post('register', body)).status, 403);
    assert.equal((await post('register', { ...body, adminSecret: 'wrong' })).status, 403);
    assert.equal((await post('setup-role', { ...body, adminSecret: process.env['ADMIN_SECRET'] })).status, 400);
  });

  it('runs a real cost-12 bcrypt comparison even when the email is missing from the database', async t => {
    const original = prisma.user.findFirst;
    Object.assign(prisma.user, { findFirst: async () => null });
    t.after(() => { prisma.user.findFirst = original; });
    const compare = t.mock.method(bcrypt, 'compare');
    const response = await post('login', { email: 'missing@example.invalid', password: 'test-only' });
    assert.equal(response.status, 401);
    assert.equal(compare.mock.callCount(), 1);
    const hash = compare.mock.calls[0]!.arguments[1];
    assert.equal(hash.length, 60);
    assert.equal(bcrypt.getRounds(hash), 12);
  });

  for (const timedOut of [false, true]) {
    it(`allows exactly one of five exchanges when Redis ${timedOut ? 'times out after writing' : 'succeeds'}`, async t => {
      const codes = new Map<string, string>();
      const original = { setex: redis.setex, multi: redis.multi };
      t.after(() => { Object.assign(redis, original); });
      Object.assign(redis, {
        async setex(key: string, ttl: number, value: string) {
          assert.equal(ttl, 60);
          codes.set(key, value);
          if (timedOut) throw new Error('Simulated timeout');
        },
        multi() {
          let key: string;
          return {
            get(id: string) { key = id; return this; },
            del(id: string) { assert.equal(id, key); return this; },
            async exec() {
              const payload = codes.get(key);
              return [[null, payload ?? null], [null, Number(codes.delete(key))]];
            },
          };
        },
      });

      const redirect = await fetch(url + '/callback', { redirect: 'manual' });
      const location = new URL(redirect.headers.get('location')!);
      assert.equal(location.pathname, '/auth/setup');
      assert.equal(location.searchParams.has('token'), false);
      const code = location.searchParams.get('code');
      assert.ok(code);
      assert.equal(codes.has('oauth:code:' + code), !timedOut);
      const responses = await Promise.all(Array.from({ length: 5 }, () => post('oauth/exchange', { code })));
      assert.deepEqual(responses.map(r => r.status).sort(), [200, 401, 401, 401, 401]);
      const { data } = await responses.find(r => r.ok)!.json();
      assert.equal(data.user.userId, 'student1');
      assert.equal((jwt.verify(data.token, secret) as jwt.JwtPayload).userId, 'student1');
    });
  }
});
