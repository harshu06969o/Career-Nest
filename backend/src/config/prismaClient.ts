/** Share one PostgreSQL connection pool across all controllers and workers in this process. */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient({
  log: process.env['NODE_ENV'] === 'development' ? ['error', 'warn'] : ['error'],
});

export default prisma;
