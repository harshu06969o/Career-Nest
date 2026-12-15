/** Exercise real JWT, routing and response handling with only local database substitutes. */
import { after, before, describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import jwt from 'jsonwebtoken';
import prisma from '../src/config/prismaClient.js';
import redisClient, { disconnectRedisReadPool } from '../src/config/redisClient.js';
import jobs from '../src/routes/job.routes.js';
import eligibility from '../src/routes/eligibility.routes.js';

// Prisma delegates are proxies. Restore just the methods replaced by this test.
function stub(t: TestContext, model: object, methods: Record<string, unknown>) {
  const original = Object.fromEntries(Object.keys(methods).map(key => [key, Reflect.get(model, key)]));
  Object.assign(model, methods);
  t.after(() => { Object.assign(model, original); });
}

const secret = 'offline-job-route-tests';
const job = {
  id: 'job1', title: 'Engineer', recruiterId: 'owner', isActive: true,
  requiredSkills: ['javascript', 'SQL'], minCgpa: 7, minExperience: 1,
};
const student = {
  id: 'profile1', firstName: 'Test', lastName: 'Student', user: { email: 'test@example.invalid' },
  parsedSkills: ['JS'], cgpa: 7, experienceYears: 0, resumeUrl: 'test.pdf',
};

describe('Job and application routes', () => {
  const app = express();
  app.use(express.json());
  app.use('/api/jobs', jobs);
  app.use('/api/eligibility', eligibility);
  const server = app.listen(0, '127.0.0.1');
  let url: string;

  before(async () => {
    process.env['JWT_SECRET'] = secret;
    process.env['SMTP_USER'] = '';
    process.env['GEMINI_API_KEY'] = '';
    disconnectRedisReadPool();
    redisClient.disconnect(false);
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    url = `http://127.0.0.1:${address.port}/api`;
  });

  after(() => { server.close(); });

  function request(path: string, role: Express.User['role'], userId: string, method = 'GET', body?: object) {
    const token = jwt.sign({ userId, role }, secret, { expiresIn: '1m' });
    return fetch(url + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : null,
    });
  }

  it('guards fixed job routes and limits applying to students', async () => {
    assert.equal((await fetch(url + '/jobs')).status, 401);
    assert.equal((await request('/jobs/my-postings', 'STUDENT', 's')).status, 403);
    assert.equal((await request('/jobs/admin-stats', 'RECRUITER', 'owner')).status, 403);
    assert.equal((await request('/eligibility/apply/job1', 'ADMIN', 'admin', 'POST')).status, 403);
  });

  it('accepts 50%, maps a duplicate insert to 409 and notifies the recruiter only once', async t => {
    stub(t, prisma.studentProfile, { findUnique: async () => student });
    stub(t, prisma.job, { findUnique: async () => job });
    let inserts = 0;
    let notices = 0;
    stub(t, prisma.application, {
      create: async ({ data }: { data: object }) => {
        assert.deepEqual(data, { studentId: student.id, jobId: job.id, matchScore: 50, status: 'PENDING' });
        if (inserts++) throw { code: 'P2002' };
        return { id: 'app1', status: 'PENDING', appliedAt: new Date() };
      },
    });
    stub(t, prisma.notification, { create: async () => { notices++; } });

    const apply = () => request('/eligibility/apply/job1', 'STUDENT', 's', 'POST');
    const responses = await Promise.all([apply(), apply()]);
    assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
    assert.equal(notices, 1);
  });

  it('distinguishes a closed job, a low score and a temporary database timeout', async t => {
    stub(t, prisma.studentProfile, { findUnique: async () => student });
    const apply = () => request('/eligibility/apply/job1', 'STUDENT', 's', 'POST');
    let current = { ...job, isActive: false };
    stub(t, prisma.job, { findUnique: async () => current });
    assert.equal((await apply()).status, 410);
    current = { ...job, requiredSkills: ['SQL'] };
    const rejected = await apply();
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).data.matchScore, 15);
    current = job;
    stub(t, prisma.application, { create: async () => { throw { code: 'P2024' }; } });
    const busy = await apply();
    assert.equal(busy.status, 503);
    assert.equal(busy.headers.get('retry-after'), '1');
  });

  it('ranks the best 20 jobs and keeps the application and chat for each job', async t => {
    const listings = Array.from({ length: 21 }, (_, i) => ({
      ...job, id: String(i), requiredSkills: i === 20 ? ['JS'] : ['SQL'],
    }));
    stub(t, prisma.studentProfile, { findUnique: async () => student });
    stub(t, prisma.job, { findMany: async () => listings });
    stub(t, prisma.application, {
      findMany: async () => [{ jobId: '20', status: 'SHORTLISTED', conversation: { id: 'chat1' } }],
    });

    const response = await request('/eligibility/matches', 'STUDENT', 's');
    assert.equal(response.status, 200);
    const { totalJobsEvaluated, data } = await response.json();
    assert.equal(totalJobsEvaluated, 21);
    assert.equal(data.length, 20);
    assert.equal(data[0].job.id, '20');
    assert.equal(data[0].matchScore, 85);
    assert.equal(data[0].applicationStatus, 'SHORTLISTED');
    assert.equal(data[0].conversationId, 'chat1');
    assert.equal(data[1].hasApplied, false);
  });

  it('allows only the owner or admin to edit a job and skips AI for an unchanged description', async t => {
    const existing = { ...job, description: 'Existing role' };
    let changes: unknown;
    stub(t, prisma.job, {
      findUnique: async () => existing,
      update: async ({ data }: { data: object }) => { changes = data; return existing; },
    });
    const body = { description: ' Existing role ', minCgpa: '0', isActive: false, recruiterId: 'other' };
    const edit = (id: string, role: Express.User['role']) => request('/jobs/job1', role, id, 'PATCH', body);
    assert.equal((await edit('other', 'RECRUITER')).status, 403);
    assert.equal(changes, undefined);
    assert.equal((await edit('owner', 'RECRUITER')).status, 200);
    assert.deepEqual(changes, { description: 'Existing role', minCgpa: 0, isActive: false });
    assert.equal((await edit('admin', 'ADMIN')).status, 200);
  });

  it('checks ownership before changes and opens a chat with the student user on shortlist', async t => {
    const path = '/jobs/applications/app1/status';
    const application = { job, student: { userId: 'student-user' }, conversation: null };
    let updates = 0;
    stub(t, prisma.application, {
      findUnique: async () => application,
      update: async () => { updates++; return { id: 'app1', status: 'SHORTLISTED' }; },
    });
    const shortlist = (id: string) => request(path, 'RECRUITER', id, 'PATCH', { status: 'SHORTLISTED' });
    assert.equal((await shortlist('other')).status, 403);
    assert.equal(updates, 0);

    stub(t, prisma.conversation, {
      upsert: async ({ create }: { create: object }) => {
        assert.deepEqual(create, { applicationId: 'app1', recruiterId: 'owner', studentId: 'student-user' });
        return { id: 'chat1' };
      },
    });
    stub(t, prisma.notification, { create: async () => ({ id: 'notice1' }) });
    const response = await shortlist('owner');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.conversationId, 'chat1');
    assert.equal(updates, 1);
  });
});
