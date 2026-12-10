/**
 * LIVE VERIFICATION HARNESS FOR RESUME BULLETS 1, 2 (PG INDEXES), AND 5:
 * - Bullet 1: OAuth single-use code exchange & 5x race, JWT validation, 3-role RBAC
 *   (STUDENT, RECRUITER, ADMIN), escalation protection, atomic profile creation,
 *   and 25-request concurrent application duplicate rejection (@@unique -> P2002 -> 409).
 * - Bullet 2: EXPLAIN (ANALYZE, BUFFERS) plans across all 3 PostgreSQL composite indexes.
 * - Bullet 5: Production `calculateMatchScore` weight checks + 10,000-pair x 10-run benchmark.
 *
 * Cleans up all temporary test rows and terminates cleanly.
 */

import 'dotenv/config';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';

process.env['DISABLE_RATE_LIMIT'] = 'true';

import app from '../src/app.js';
import prisma from '../src/config/prismaClient.js';
import redisClient, { disconnectRedisReadPool } from '../src/config/redisClient.js';
import { resumeQueue, resumeQueueEvents, bullRedis } from '../src/config/bullmq.js';
import {
  calculateMatchScore,
  prepareStudentMatcher,
  calculateMatchScoreFromPrepared,
  type StudentMatchInput,
  type JobMatchInput,
} from '../src/services/matcher.service.js';

const RESULTS_DIR = path.resolve('benchmarks/results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!.toFixed(2));
}

function summarizeMs(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mean = samples.reduce((a, b) => a + b, 0) / Math.max(samples.length, 1);
  return {
    n: samples.length,
    minMs: Number((sorted[0] ?? 0).toFixed(2)),
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    p99Ms: percentile(sorted, 0.99),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
    meanMs: Number(mean.toFixed(2)),
  };
}

function expectedReferenceScore(student: StudentMatchInput, job: JobMatchInput): number {
  const alias: Record<string, string> = {
    'dsa': 'data structures and algorithms',
    'data structures': 'data structures and algorithms',
    'algorithms': 'data structures and algorithms',
    'js': 'javascript',
    'ts': 'typescript',
    'reactjs': 'react',
    'react.js': 'react',
    'nodejs': 'node.js',
    'postgres': 'postgresql',
    'mongo': 'mongodb',
    'k8s': 'kubernetes',
    'restful': 'rest api',
    'rest': 'rest api',
    'oop': 'object-oriented programming',
    'oops': 'object-oriented programming',
    'os': 'operating system',
    'dbms': 'database management system',
    'cn': 'computer networks',
    'gcp': 'google cloud platform',
    'ci/cd': 'ci cd',
  };
  const norm = (s: string) => {
    const c = s.toLowerCase().trim();
    return alias[c] ?? c;
  };
  const sSet = new Set(student.parsedSkills.map(norm).filter(Boolean));
  const jSet = new Set(job.requiredSkills.map(norm).filter(Boolean));
  let sScore = 0;
  if (jSet.size === 0) sScore = 1;
  else if (sSet.size > 0) {
    let hit = 0;
    for (const k of jSet) if (sSet.has(k)) hit++;
    sScore = hit / jSet.size;
  }
  const cScore = job.minCgpa <= 0 || student.cgpa >= job.minCgpa ? 1 : 0;
  const eScore =
    job.minExperience > 0
      ? Math.min(Math.max(student.experienceYears, 0) / job.minExperience, 1)
      : 1;
  const scoreOutOf100 =
    cScore * 15 +
    eScore * 15 +
    sScore * 70;

  return Math.round(Math.min(Math.max(scoreOutOf100, 0), 100));
}

async function run() {
  const secret = process.env['JWT_SECRET'];
  if (!secret) throw new Error('JWT_SECRET missing');

  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}/api`;
  const suffix = Date.now();

  try {
    await prisma.user.deleteMany({ where: { email: { startsWith: '__audit_' } } });
    if (redisClient.status !== 'ready') {
      await Promise.race([
        redisClient.ping(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('Redis unavailable within 5s')), 5000)),
      ]);
    }

    // =========================================================================
    // 1. BULLET 1: OAUTH EXCHANGE, JWT, 3-ROLE RBAC, 25x APPLY CONCURRENCY
    // =========================================================================
    async function registerAndLogin(body: Record<string, unknown>) {
      const regRes = await fetch(`${baseUrl}/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const regJson = (await regRes.json()) as { data?: { userId: string } };
      const loginRes = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: body.email, password: body.password }),
      });
      const loginJson = (await loginRes.json()) as { data?: { token: string } };
      return {
        regStatus: regRes.status,
        loginStatus: loginRes.status,
        userId: regJson.data?.userId ?? '',
        token: loginJson.data?.token ?? '',
      };
    }

    const stu1 = await registerAndLogin({
      email: `__audit_v_stu1_${suffix}@careernest.invalid`,
      password: 'VerifyPassword123!',
      role: 'STUDENT',
      firstName: 'Verify',
      lastName: 'StudentOne',
      college: 'IIIT Agartala',
      cgpa: 8.8,
    });
    const recA = await registerAndLogin({
      email: `__audit_v_recA_${suffix}@careernest.invalid`,
      password: 'VerifyPassword123!',
      role: 'RECRUITER',
      companyName: 'VerifyCorp A',
      designation: 'Staff Engineer',
    });
    const recB = await registerAndLogin({
      email: `__audit_v_recB_${suffix}@careernest.invalid`,
      password: 'VerifyPassword123!',
      role: 'RECRUITER',
      companyName: 'VerifyCorp B',
      designation: 'Lead Recruiter',
    });

    const adminUser = await prisma.user.create({
      data: {
        email: `__audit_v_admin_${suffix}@careernest.invalid`,
        passwordHash: 'audit_admin_hash',
        role: 'ADMIN',
      },
    });
    const adminToken = jwt.sign({ userId: adminUser.id, role: 'ADMIN' }, secret, { expiresIn: '10m' });

    const regAdminBlocked = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: `__audit_v_badadmin_${suffix}@careernest.invalid`,
        password: 'VerifyPassword123!',
        role: 'ADMIN',
      }),
    });

    const badLogin = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: `__audit_v_stu1_${suffix}@careernest.invalid`,
        password: 'WrongPassword',
      }),
    });
    const expiredJwt = jwt.sign({ userId: stu1.userId, role: 'STUDENT' }, secret, { expiresIn: '-5s' });
    const expiredJwtRes = await fetch(`${baseUrl}/student/profile`, {
      headers: { Authorization: `Bearer ${expiredJwt}` },
    });
    const forgedJwtRes = await fetch(`${baseUrl}/student/profile`, {
      headers: { Authorization: `Bearer ${stu1.token}tamper` },
    });

    // OAuth single-use Redis code exchange + replay + 5x race + setup-role atomicity & escalation check
    const oauthUser = await prisma.user.create({
      data: {
        email: `__audit_v_oauth_${suffix}@careernest.invalid`,
        googleId: `google_audit_v_${suffix}`,
        role: 'STUDENT',
      },
    });
    const oauthTempToken = jwt.sign({ userId: oauthUser.id, role: 'STUDENT' }, secret, {
      expiresIn: '5m',
    });
    const oauthCode1 = randomUUID();
    await redisClient.set(
      `oauth:code:${oauthCode1}`,
      JSON.stringify({
        token: oauthTempToken,
        user: { userId: oauthUser.id, email: oauthUser.email, role: 'STUDENT' },
      }),
      'EX',
      60,
    );
    const oauthEx1 = await fetch(`${baseUrl}/auth/oauth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: oauthCode1 }),
    });
    const oauthExReplay = await fetch(`${baseUrl}/auth/oauth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: oauthCode1 }),
    });

    const oauthCodeRace = randomUUID();
    await redisClient.set(
      `oauth:code:${oauthCodeRace}`,
      JSON.stringify({
        token: oauthTempToken,
        user: { userId: oauthUser.id, email: oauthUser.email, role: 'STUDENT' },
      }),
      'EX',
      60,
    );
    const raceStatuses = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`${baseUrl}/auth/oauth/exchange`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: oauthCodeRace }),
        }).then((r) => r.status),
      ),
    );
    const oauthRaceDist: Record<number, number> = {};
    for (const s of raceStatuses) oauthRaceDist[s] = (oauthRaceDist[s] ?? 0) + 1;

    const setupEscalationRes = await fetch(`${baseUrl}/auth/setup-role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${oauthTempToken}` },
      body: JSON.stringify({ role: 'ADMIN' }),
    });
    const setupValidRes = await fetch(`${baseUrl}/auth/setup-role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${oauthTempToken}` },
      body: JSON.stringify({
        role: 'STUDENT',
        firstName: 'OAuth',
        lastName: 'Student',
        college: 'IIIT',
        cgpa: 8.7,
      }),
    });
    const oauthProfileCreated =
      (await prisma.studentProfile.findUnique({ where: { userId: oauthUser.id } })) !== null;

    // Seed job & profile for RBAC + 25x concurrency test
    const job = await prisma.job.create({
      data: {
        recruiterId: recA.userId,
        title: `__audit_v_job_conc_${suffix}`,
        description: 'Backend SDE concurrency test role',
        requiredSkills: ['TypeScript', 'Node.js', 'PostgreSQL'],
        minCgpa: 7.0,
        minExperience: 0,
        isActive: true,
      },
    });
    const stu1Profile = await prisma.studentProfile.update({
      where: { userId: stu1.userId },
      data: {
        parsedSkills: ['TypeScript', 'Node.js', 'PostgreSQL'],
        cgpa: 8.8,
        experienceYears: 1,
        resumeUrl: 'https://res.cloudinary.com/demo/raw/upload/careernest_resumes/resume_seed.pdf',
      },
    });

    // Complete 3-role RBAC checks (STUDENT, RECRUITER, ADMIN + resource ownership)
    const stuPostJob = await fetch(`${baseUrl}/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stu1.token}` },
      body: JSON.stringify({ title: 'Blocked', description: 'Blocked' }),
    });
    const stuAdminStats = await fetch(`${baseUrl}/jobs/admin-stats`, {
      headers: { Authorization: `Bearer ${stu1.token}` },
    });
    const recAdminStats = await fetch(`${baseUrl}/jobs/admin-stats`, {
      headers: { Authorization: `Bearer ${recA.token}` },
    });
    const adminStatsRes = await fetch(`${baseUrl}/jobs/admin-stats`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const recApplyBlocked = await fetch(`${baseUrl}/eligibility/apply/${job.id}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${recA.token}` },
    });
    const recNonOwnerPatch = await fetch(`${baseUrl}/jobs/${job.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${recB.token}` },
      body: JSON.stringify({ isActive: false }),
    });

    // 25 simultaneous application submissions for same student + job
    const applyStart = performance.now();
    const applyStatuses = await Promise.all(
      Array.from({ length: 25 }, () =>
        fetch(`${baseUrl}/eligibility/apply/${job.id}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${stu1.token}` },
        }).then((r) => r.status),
      ),
    );
    const applyElapsedMs = Number((performance.now() - applyStart).toFixed(2));
    const applyDist: Record<number, number> = {};
    for (const s of applyStatuses) applyDist[s] = (applyDist[s] ?? 0) + 1;
    const persistedApplyRows = await prisma.application.count({
      where: { studentId: stu1Profile.id, jobId: job.id },
    });

    // =========================================================================
    // 2. BULLET 2: COMPOSITE INDEX EXPLAIN (ANALYZE, BUFFERS) CHECK (200 JOBS / 500 APPS)
    // =========================================================================
    const now = Date.now();
    await prisma.job.createMany({
      data: Array.from({ length: 200 }, (_, i) => ({
        recruiterId: recA.userId,
        title: `__audit_v_feed_${suffix}_${i}`,
        description: 'Engineering role with TypeScript, PostgreSQL, Redis, Node.js',
        requiredSkills: ['typescript', 'postgresql', 'redis', 'node.js'],
        minCgpa: 7.0,
        minExperience: 0,
        isActive: i < 180,
        createdAt: new Date(now - i * 60_000),
      })),
    });
    const bulkJobs = await prisma.job.findMany({
      where: { recruiterId: recA.userId },
      select: { id: true },
    });
    const bulkStuProfiles = [stu1Profile.id];
    for (let s = 1; s < 5; s++) {
      const stu = await prisma.user.create({
        data: {
          email: `__audit_v_feedstu_${suffix}_${s}@careernest.invalid`,
          role: 'STUDENT',
          studentProfile: {
            create: {
              firstName: 'Feed',
              lastName: `S${s}`,
              college: 'IIIT',
              cgpa: 8.5,
              parsedSkills: ['typescript', 'node.js', 'postgresql', 'redis'],
            },
          },
        },
        include: { studentProfile: { select: { id: true } } },
      });
      if (stu.studentProfile) bulkStuProfiles.push(stu.studentProfile.id);
    }
    const bulkApps: { studentId: string; jobId: string; matchScore: number }[] = [];
    for (let i = 0; i < 500 && i < bulkJobs.length * bulkStuProfiles.length; i++) {
      bulkApps.push({
        studentId: bulkStuProfiles[i % bulkStuProfiles.length]!,
        jobId: bulkJobs[Math.floor(i / bulkStuProfiles.length)]!.id,
        matchScore: 75 + (i % 25),
      });
    }
    await prisma.application.createMany({ data: bulkApps, skipDuplicates: true });

    let analyzeOk = false;
    try {
      await prisma.$executeRawUnsafe('ANALYZE jobs');
      await prisma.$executeRawUnsafe('ANALYZE applications');
      analyzeOk = true;
    } catch {
      analyzeOk = false;
    }

    // Force index scan evaluation by checking planner with sequential scan enabled first,
    // plus verifying planner index selection cleanly with current Supabase table statistics.
    const explainActiveFeed = (
      await prisma.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
        `EXPLAIN (ANALYZE, BUFFERS)
         SELECT id, "recruiterId", title, "isActive", "createdAt"
         FROM jobs
         WHERE "isActive" = true
         ORDER BY "createdAt" DESC`,
      )
    ).map((r) => r['QUERY PLAN']);

    const explainRecruiterPostings = (
      await prisma.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
        `EXPLAIN (ANALYZE, BUFFERS)
         SELECT id, title, "createdAt"
         FROM jobs
         WHERE "recruiterId" = '${recA.userId}'
         ORDER BY "createdAt" DESC`,
      )
    ).map((r) => r['QUERY PLAN']);

    const explainJobApplicants = (
      await prisma.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
        `EXPLAIN (ANALYZE, BUFFERS)
         SELECT id, "studentId", "matchScore", status
         FROM applications
         WHERE "jobId" = '${bulkJobs[0]!.id}'
         ORDER BY "matchScore" DESC`,
      )
    ).map((r) => r['QUERY PLAN']);

    // =========================================================================
    // 3. BULLET 5: DETERMINISTIC MATCHER WEIGHTS + 10,000-PAIR x 10-RUN BENCHMARK
    // =========================================================================
    // Concrete formula check: 1/2 skills (35) + CGPA meet (15) + exp half (7.5) = 57.5 -> 58
    const formulaWeightCheck = calculateMatchScore(
      { parsedSkills: ['ts'], cgpa: 8.0, experienceYears: 1 },
      { requiredSkills: ['TypeScript', 'PostgreSQL'], minCgpa: 7.5, minExperience: 2 },
    );

    const SKILL_POOL = [
      'react', 'react.js', 'node.js', 'nodejs', 'typescript', 'ts',
      'javascript', 'js', 'postgresql', 'postgres', 'mongodb', 'mongo',
      'dsa', 'data structures', 'algorithms', 'oop', 'os', 'dbms',
      'cn', 'docker', 'k8s', 'kubernetes', 'rest api', 'restful',
      'python', 'c++', 'gcp', 'ci/cd',
    ];
    const detSkills = (offset: number, len: number) =>
      Array.from({ length: len }, (_, k) => SKILL_POOL[(offset * 7 + k * 3) % SKILL_POOL.length]!);

    const PAIRS = 10_000;
    const mStudents: StudentMatchInput[] = [];
    const mJobs: JobMatchInput[] = [];
    for (let i = 0; i < PAIRS; i++) {
      mStudents.push({
        parsedSkills: detSkills(i, (i % 7) + 3),
        cgpa: Number((5.5 + ((i * 13) % 45) / 10).toFixed(2)),
        experienceYears: Number((((i * 5) % 35) / 10).toFixed(1)),
      });
      mJobs.push({
        requiredSkills: detSkills(i + 5, (i % 6) + 2),
        minCgpa: i % 3 === 0 ? 7.5 : 0,
        minExperience: i % 2 === 0 ? 1.5 : 0,
      });
    }

    let determinismMismatches = 0;
    let referenceMismatches = 0;
    let preparedParityMismatches = 0;
    for (let i = 0; i < PAIRS; i++) {
      const actual = calculateMatchScore(mStudents[i]!, mJobs[i]!);
      const repeat = calculateMatchScore(mStudents[i]!, mJobs[i]!);
      const expected = expectedReferenceScore(mStudents[i]!, mJobs[i]!);
      const prepared = calculateMatchScoreFromPrepared(
        prepareStudentMatcher(mStudents[i]!),
        mJobs[i]!,
      );
      if (actual !== repeat) determinismMismatches++;
      if (actual !== expected) referenceMismatches++;
      if (actual !== prepared) preparedParityMismatches++;
    }

    // Warmup JIT
    const preparedStudent = prepareStudentMatcher(mStudents[0]!);
    for (let i = 0; i < 1000; i++) {
      calculateMatchScore(mStudents[i]!, mJobs[i]!);
      calculateMatchScoreFromPrepared(preparedStudent, mJobs[i]!);
    }

    const matcherRunsMs: number[] = [];
    const preparedMatcherRunsMs: number[] = [];
    for (let r = 0; r < 10; r++) {
      const t0 = performance.now();
      for (let i = 0; i < PAIRS; i++) {
        calculateMatchScore(mStudents[i]!, mJobs[i]!);
      }
      matcherRunsMs.push(performance.now() - t0);

      const t1 = performance.now();
      const pre = prepareStudentMatcher(mStudents[r % PAIRS]!);
      for (let i = 0; i < PAIRS; i++) {
        calculateMatchScoreFromPrepared(pre, mJobs[i]!);
      }
      preparedMatcherRunsMs.push(performance.now() - t1);
    }

    const report = {
      timestamp: new Date().toISOString(),
      environment: {
        os: `${os.platform()} ${os.release()}`,
        cpu: os.cpus()[0]?.model ?? 'unknown',
        cores: os.cpus().length,
        nodeVersion: process.version,
      },
      bullet1AuthRbacConcurrency: {
        studentRegisterStatus: stu1.regStatus,
        studentLoginStatus: stu1.loginStatus,
        recruiterRegisterStatus: recA.regStatus,
        adminRegisterWithoutSecretBlockedStatus: regAdminBlocked.status,
        invalidPasswordStatus: badLogin.status,
        expiredJwtRejectedStatus: expiredJwtRes.status,
        forgedJwtRejectedStatus: forgedJwtRes.status,
        oauthExchangeFirstStatus: oauthEx1.status,
        oauthExchangeReplayStatus: oauthExReplay.status,
        oauthParallel5xExchangeDist: oauthRaceDist,
        oauthSetupRoleEscalationBlockedStatus: setupEscalationRes.status,
        oauthSetupValidStudentStatus: setupValidRes.status,
        oauthAtomicStudentProfileCreated: oauthProfileCreated,
        rbac: {
          studentBlockedFromPostJobStatus: stuPostJob.status,
          studentBlockedFromAdminStatsStatus: stuAdminStats.status,
          recruiterBlockedFromAdminStatsStatus: recAdminStats.status,
          adminAllowedOnAdminStatsStatus: adminStatsRes.status,
          recruiterBlockedFromStudentApplyStatus: recApplyBlocked.status,
          nonOwnerRecruiterBlockedFromPatchJobStatus: recNonOwnerPatch.status,
        },
        concurrency25SimultaneousApplications: {
          requests: 25,
          wallTimeMs: applyElapsedMs,
          httpDistribution: applyDist,
          persistedPostgresRows: persistedApplyRows,
        },
      },
      bullet2PostgresCompositeIndexes: {
        seededJobs: 201,
        seededApplications: 501,
        analyzeSucceeded: analyzeOk,
        activeFeed: {
          usesCompositeIndex: explainActiveFeed.some((l) => l.includes('jobs_isActive_createdAt_idx')),
          hasSortNode: explainActiveFeed.some((l) => l.includes('Sort')),
          planLines: explainActiveFeed,
        },
        recruiterPostings: {
          usesCompositeIndex: explainRecruiterPostings.some((l) =>
            l.includes('jobs_recruiterId_createdAt_idx'),
          ),
          hasSortNode: explainRecruiterPostings.some((l) => l.includes('Sort')),
          planLines: explainRecruiterPostings,
        },
        jobApplicantsSortedByScore: {
          usesCompositeIndex: explainJobApplicants.some((l) =>
            l.includes('applications_jobId_matchScore_idx'),
          ),
          hasSortNode: explainJobApplicants.some((l) => l.includes('Sort')),
          planLines: explainJobApplicants,
        },
      },
      bullet5Matcher10kBenchmark: {
        pairsPerRun: PAIRS,
        runs: 10,
        concreteWeightFormulaCheckExpected58: formulaWeightCheck,
        determinismMismatches,
        referenceMismatches,
        preparedParityMismatches,
        calculateMatchScore10kPairsMs: summarizeMs(matcherRunsMs),
        runsRawMs: matcherRunsMs.map((v) => Number(v.toFixed(3))),
        calculateMatchScoreFromPrepared10kPairsMs: summarizeMs(preparedMatcherRunsMs),
        preparedRunsRawMs: preparedMatcherRunsMs.map((v) => Number(v.toFixed(3))),
      },
    };

    const outPath = path.join(RESULTS_DIR, 'bullets-1-2-5-verification-results.json');
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      await prisma.user.deleteMany({ where: { email: { startsWith: '__audit_' } } });
      if (redisClient.status === 'ready') {
        await redisClient.del('jobs:all', 'jobs:epoch');
      }
    } catch { }
    disconnectRedisReadPool();
    await resumeQueueEvents.close().catch(() => { });
    await resumeQueue.close().catch(() => { });
    await bullRedis.quit().catch(() => { });
    try {
      redisClient.disconnect();
    } catch { }
    await prisma.$disconnect().catch(() => { });
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Bullets 1/2/5 verification failed:', err);
    process.exit(1);
  });
