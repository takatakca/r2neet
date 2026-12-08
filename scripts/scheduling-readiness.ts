/**
 * Can a customer book anything? Read-only, counts only.
 *
 *   npm run scheduling:check            prints the report, always exits 0
 *   npm run scheduling:check -- --strict  exits 2 when nothing is bookable
 *
 * Runs after every Deploy (warning only) and as the "scheduling" task of the
 * Server admin workflow. The repository and its Actions logs are public, so
 * this prints no name, id, email or working hour: counts and a diagnosis.
 * Issue #73.
 */
import { PrismaClient } from '@prisma/client';
import { SERVICES } from '../src/data/catalogue.js';
import { loadBusy, loadStaff } from '../src/db/prisma-repositories.js';
import { assessCapacity, formatCapacityReport, torontoDateKeys } from '../src/scheduling/readiness.js';
import { localToUtc } from '../src/scheduling/availability.js';

const strict = process.argv.includes('--strict');
const DAYS = 14;

const url = process.env.PRISMA_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) {
  console.error('Set PRISMA_DATABASE_URL (or DATABASE_URL) to check scheduling capacity.');
  process.exit(1);
}

const prisma = new PrismaClient({ datasources: { db: { url } } });

try {
  const now = new Date();
  const keys = torontoDateKeys(now, DAYS + 1);
  const [y0, m0, d0] = keys[0]!.split('-').map(Number) as [number, number, number];
  const [y1, m1, d1] = keys[DAYS]!.split('-').map(Number) as [number, number, number];
  const window = { startUtc: localToUtc(y0, m0, d0, 0), endUtc: localToUtc(y1, m1, d1, 0) };

  const [staff, busy] = await Promise.all([loadStaff(prisma), loadBusy(prisma, window)]);
  const report = assessCapacity({ services: SERVICES, staff, busy, now, days: DAYS });

  for (const line of formatCapacityReport(report)) console.log(line);
  if (report.diagnosis !== 'OK') {
    // A GitHub Actions annotation, so the run summary shows it too.
    console.log(`::warning title=No online booking times::${report.diagnosis} — customers see no times on r2nette.ca. Issue #73.`);
    if (strict) process.exitCode = 2;
  }
} catch (e) {
  // Never print the raw error: it can carry the connection string.
  const first = (String((e as Error)?.message ?? e)
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0) ?? 'unknown error').replace(/postgres(ql)?:\/\/\S+/g, 'postgresql://***');
  console.error(`Scheduling capacity check failed: ${first.slice(0, 160)}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
