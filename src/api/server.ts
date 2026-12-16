import { PrismaClient } from '@prisma/client';
import { createApi } from './app.js';
import { SupabasePhoneAuthProvider } from '../identity/identity.js';
import { LiveStripeProvider } from '../payments/stripe-provider.js';
import { GooglePlacesProvider } from '../integrations/places.js';
import { dispatchOrigin } from '../scheduling/dispatch-origin.js';
import { resolveDatabase } from '../db/safety.js';
import { integrationStatus } from '../data/repositories.js';
import { FacebookRequestService } from './facebook.js';
import { facebookConfigFromEnv, liveFacebookGraph } from '../integrations/facebook.js';
import {
  validateProductionConfig,
  installGracefulShutdown,
  notFoundHandler,
  consoleSink,
} from './hardening.js';

/**
 * Development/production entrypoint.
 *
 * Every integration is optional. A missing credential produces a
 * NOT_CONFIGURED route, never a fake success.
 */
const db = resolveDatabase(process.env);
const prisma = new PrismaClient();

const stripe = new LiveStripeProvider();
const places = new GooglePlacesProvider();
const facebookConfig = facebookConfigFromEnv();
const facebookGraph = liveFacebookGraph(facebookConfig);
const facebookRequests = new FacebookRequestService(prisma, facebookGraph, process.env.PUBLIC_URL ?? 'https://r2nette.ca');

let shuttingDown = false;

const app = createApi({
  prisma,
  facebook: { config: facebookConfig, graph: facebookGraph, service: facebookRequests },
  hardening: {
    enabled: true,
    hsts: process.env.NODE_ENV === 'production',
    requireHttps: process.env.REQUIRE_HTTPS !== 'false' && process.env.NODE_ENV === 'production',
    rateLimit: process.env.RATE_LIMIT !== 'false',
    isShuttingDown: () => shuttingDown,
  },
  // The log sink makes a refused SMS visible in the container log (status
  // and GoTrue error code, never the phone) instead of a silent 503.
  verification: new SupabasePhoneAuthProvider(process.env, fetch, consoleSink),
  phoneLogin: process.env.R2NETTE_PHONE_LOGIN === 'true',
  // No test mode in production (owner order 2026-12-05): a sk_test_ key leaves
  // card payment NOT_CONFIGURED instead of taking fake payments; the site keeps
  // running and bookings stay pay-after-service.
  stripe: stripe.configured && !(process.env.NODE_ENV === 'production' && stripe.isTestMode) ? stripe : undefined,
  places: places.configured ? places : undefined,
  origin: dispatchOrigin(process.env),
});

// Serve the BUILT frontend. Never raw source, never a loose HTML file.
// Clean paths match vite.config.ts. The dev server rewrites them; production
// has to do the same or /login, /verify and /signup 404 after the image boots.
import express from 'express';
import path from 'node:path';
const dist = path.resolve('dist');
const pages: Record<string, string> = {
  '/book': 'index.html',
  '/auth': 'email.html',
  '/login': 'email.html',
  '/verify': 'verify.html',
  '/signup': 'email.html',
  '/account': 'account.html',
  '/admin': 'admin.html',
  '/crew': 'crew.html',
  '/phone-login': 'auth.html',
  '/profile': 'signup.html',
  '/commercial': 'commercial.html',
  '/payment': 'payment.html',
  '/terms': 'terms.html',
  '/privacy': 'privacy.html',
};
// Phone sign-in is off (owner order 2026-11-12): its pages go to the email and
// Google sign-in instead of a dead end.
const phoneLoginPages = new Set(['/phone-login', '/verify', '/profile']);
for (const [route, file] of Object.entries(pages)) {
  app.get(route, (_req, res) => {
    // "/auth" used to be the Account menu link and showed the sign-in page even to a
    // signed-in customer. The menu now goes to /account; old links and bookmarks follow it.
    if (route === '/auth') {
      res.redirect(302, '/account');
      return;
    }
    if (process.env.R2NETTE_PHONE_LOGIN !== 'true' && phoneLoginPages.has(route)) {
      res.redirect(302, '/login');
      return;
    }
    res.sendFile(path.join(dist, file));
  });
}
app.use(express.static(dist));
app.use(notFoundHandler());

const problems = validateProductionConfig(process.env);
for (const p of problems) {
  console.error(`[config ${p.severity}] ${p.message}`);
}
if (problems.some((p) => p.severity === 'FATAL')) {
  console.error('Refusing to start in an unsafe configuration.');
  process.exit(1);
}

const host = process.env.HOST ?? '0.0.0.0';
const port = Number(process.env.PORT ?? 3000);
const server = app.listen(port, host, () => {
  console.log(`R2NETTE API on ${host}:${port} — database ${db.describe} (${db.environment})`);
  for (const i of integrationStatus(process.env)) {
    console.log(`  ${i.status === 'CONNECTED' ? '✓' : '·'} ${i.label}: ${i.status}`);
  }
});

let facebookRecovery: Promise<void> = Promise.resolve();
const recoverFacebook = () => {
  facebookRecovery = facebookRequests.recoverPending().catch(() => console.error('[facebook] Recovery deferred; persisted work will be checked again.'));
};
recoverFacebook();
const facebookTimer = setInterval(recoverFacebook, 15_000);
facebookTimer.unref();

const shutdown = installGracefulShutdown({
  server,
  onDrain: async () => {
    clearInterval(facebookTimer);
    await facebookRecovery;
    await facebookRequests.idle();
    await prisma.$disconnect();
  },
});
shuttingDown = false;
setInterval(() => {
  shuttingDown = shutdown.isShuttingDown();
}, 500).unref();
