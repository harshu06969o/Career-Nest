-- DropIndex
DROP INDEX "jobs_recruiterId_idx";

-- DropIndex
DROP INDEX "jobs_isActive_idx";

-- DropIndex
DROP INDEX "applications_jobId_idx";

-- CreateIndex
CREATE INDEX "jobs_recruiterId_createdAt_idx" ON "jobs"("recruiterId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "jobs_isActive_createdAt_idx" ON "jobs"("isActive", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "applications_jobId_matchScore_idx" ON "applications"("jobId", "matchScore" DESC);

-- CreateIndex
CREATE INDEX "notifications_userId_createdAt_idx" ON "notifications"("userId", "createdAt" DESC);
