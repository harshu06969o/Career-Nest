/**
 * @file prismaClient.ts
 * @description Database Connection Singleton (Prisma ORM).
 *
 * What is this file?
 * This file creates and exports a single shared instance of PrismaClient.
 * PrismaClient is our bridge to the PostgreSQL database. Whenever any controller
 * or service needs to read or write data (e.g. `prisma.user.findUnique()`),
 * it imports this exact instance.
 *
 * Why a Singleton?
 * Creating multiple instances of PrismaClient would open too many parallel
 * connections to PostgreSQL, quickly exhausting the database connection pool.
 * By exporting a single instance, the entire Node.js server reuses the same connection pool.
 */

import { PrismaClient } from '@prisma/client';

// Configure query logging: show errors and warnings in dev mode, only errors in production
const prisma = new PrismaClient({
  log: process.env['NODE_ENV'] === 'development' ? ['error', 'warn'] : ['error'],
});

export default prisma;
