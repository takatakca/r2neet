import { existsSync, readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { runSyncPreflight } from '../src/integrations/takatak-sync-preflight.js';

/**
 * Read-only. Prints whether the TAKATAK data sync is safe to enable and why
 * not. Never prints a secret, never writes, never enables anything.
 * Exit code 0 = every blocking check passed, 1 = at least one failed.
 */
if (existsSync('.env')) {
  for (const line of readFileSync('.env', 'utf8').split('\n')) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (match && !process.env[match[1]!]) {
      process.env[match[1]!] = match[2]!.trim().replace(/^["']|["']$/g, '');
    }
  }
}

const url = process.env.PRISMA_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) {
  console.error('Set PRISMA_DATABASE_URL or DATABASE_URL.');
  process.exit(2);
}

const prisma = new PrismaClient({ datasources: { db: { url } } });
try {
  const result = await runSyncPreflight(prisma, process.env);
  for (const c of result.checks) {
    console.log(`${c.ok ? 'PASS' : c.blocking ? 'FAIL' : 'WARN'}  ${c.key}: ${c.detail}`);
  }
  console.log(JSON.stringify({ ready: result.ready, senderEnabled: result.senderEnabled, outbox: result.outbox }));
  process.exitCode = result.ready ? 0 : 1;
} finally {
  await prisma.$disconnect();
}
