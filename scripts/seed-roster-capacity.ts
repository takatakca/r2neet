/**
 * Declare discretionary booking capacity (owner decision 2026-12-18):
 * two internal "Femme de ménage" roster entries, 7 days a week, 08:00-17:00
 * America/Toronto. This is a capacity ceiling the owner manages after each
 * booking, not named employees and not a customer-facing choice.
 * Idempotent: re-running renames legacy labels, reactivates, and resets the
 * same weekly availability without duplicating. Empty skills = all services.
 *
 *   npm run roster:seed
 */
import { readFileSync, existsSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { RosterService } from '../src/staff/roster-service.js';

if (existsSync('.env')) {
  for (const line of readFileSync('.env', 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m && !process.env[m[1]!]) process.env[m[1]!] = m[2]!.trim().replace(/^["']|["']$/g, '');
  }
}

const url = process.env.PRISMA_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) {
  console.error('Set PRISMA_DATABASE_URL (or DATABASE_URL) before seeding roster capacity.');
  process.exit(1);
}

const prisma = new PrismaClient({ datasources: { db: { url } } });
const roster = new RosterService(prisma);
const availability = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
  weekday,
  startMinute: 8 * 60,
  endMinute: 17 * 60,
}));
const targets = [
  { name: 'Femme de ménage 1', legacy: ['Équipe Rapide 1', 'Equipe Rapide 1'] },
  { name: 'Femme de ménage 2', legacy: ['Équipe Rapide 2', 'Equipe Rapide 2'] },
];

try {
  for (const target of targets) {
    let member =
      (await prisma.staff.findFirst({ where: { displayName: target.name } })) ??
      (await prisma.staff.findFirst({ where: { displayName: { in: target.legacy } } }));
    if (!member) {
      member = await roster.create({ displayName: target.name, availability, skills: [] });
      console.log(`Created ${target.name} (7 days, 08:00-17:00).`);
    } else {
      if (member.displayName !== target.name) {
        member = await prisma.staff.update({
          where: { id: member.id },
          data: { displayName: target.name },
        });
        console.log(`Renamed legacy roster entry to ${target.name}.`);
      }
      if (!member.active) await roster.setActive(member.id, true);
      await roster.setAvailability(member.id, availability);
      await roster.setSkills(member.id, []);
      console.log(`Updated ${target.name} (7 days, 08:00-17:00).`);
    }
  }
  const coverage = await roster.coverage();
  for (const day of coverage) {
    console.log(`${day.name}: ${day.cleaners} cleaner(s) declared`);
  }
} finally {
  await prisma.$disconnect();
}
