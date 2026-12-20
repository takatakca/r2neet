import { describe, it, expect } from 'vitest';
import request from 'supertest';
import express from 'express';
import { readFileSync, existsSync } from 'node:fs';
import { createOpsApi } from '../src/api/ops.js';

// Phase 1 admin Today (Matt 2026-12-19): new admin read models must stay
// behind staff auth — customer data is never public.
describe('admin Today phase 1 auth gates', () => {
  const app = express();
  // No cookie => requirePermission throws before any prisma access.
  app.use(createOpsApi({ prisma: {} as never }));

  it.each([
    '/api/v1/admin/today',
    '/api/v1/admin/week',
    '/api/v1/admin/customers',
    '/api/v1/admin/customers/some-id',
    '/api/v1/admin/price-book',
  ])('GET %s requires staff sign-in', async (path) => {
    const res = await request(app).get(path);
    expect(res.status).toBe(401);
  });

  it('POST booking status requires staff sign-in', async () => {
    const res = await request(app)
      .post('/api/v1/admin/bookings/some-id/status')
      .send({ status: 'EN_ROUTE' });
    expect(res.status).toBe(401);
  });
});

describe('admin Today phase 1 frontend wiring', () => {
  const admin = readFileSync(new URL('../web/admin.html', import.meta.url), 'utf8');
  const crew = readFileSync(new URL('../web/crew.html', import.meta.url), 'utf8');

  it('routes Today, Week, Customers and Price book', () => {
    for (const route of ['today', 'week', 'customers', 'pricebook']) {
      expect(admin).toContain(`data-nav="${route}"`);
      expect(admin).toContain(`case '${route}':`);
    }
    expect(admin).toContain('/api/v1/admin/today?date=');
    expect(admin).toContain('/api/v1/admin/week?start=');
    expect(admin).toContain('/api/v1/admin/customers');
    expect(admin).toContain('/api/v1/admin/price-book');
  });

  it('one-tap assign, unassign and status advance reuse dispatch endpoints', () => {
    expect(admin).toContain('assignToday');
    expect(admin).toContain('/assign`,{method:\'POST\'');
    expect(admin).toContain('unassignToday');
    expect(admin).toContain('advanceToday');
    expect(admin).toContain('/status`,{method:\'POST\'');
  });

  it('job card shows payment state, call/text/directions and price lines', () => {
    expect(admin).toContain('payPill');
    expect(admin).toContain('tel:');
    expect(admin).toContain('sms:');
    expect(admin).toContain('google.com/maps/dir');
    expect(admin).toContain('priceLines');
    expect(admin).toContain('valueWithTaxCents');
  });

  it('new admin screens speak FR/EN/ES', () => {
    expect(admin).toContain("localStorage.getItem('r2n-admin-lang')");
    expect(admin).toContain("Aujourd'hui");
    expect(admin).toContain('Sin trabajos');
  });

  it('crew view has PWA install prompt and a real manifest', () => {
    expect(crew).toContain('beforeinstallprompt');
    expect(crew).toContain('installCrew');
    expect(existsSync(new URL('../web/public/crew-manifest.json', import.meta.url))).toBe(true);
    const manifest = JSON.parse(
      readFileSync(new URL('../web/public/crew-manifest.json', import.meta.url), 'utf8'),
    ) as { start_url: string; display: string };
    expect(manifest.start_url).toContain('/crew');
    expect(manifest.display).toBe('standalone');
  });
});
