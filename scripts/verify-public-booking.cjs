// Exercise the public customer flow with the production catalogue and quote API.
// Stops at the sign-in form, before entering contact information or reserving time.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { mkdir } = require('node:fs/promises');
const { join } = require('node:path');

async function verify(browser, origin, locale, width) {
  const context = await browser.newContext({
    locale, viewport: { width, height: 900 }, reducedMotion: 'reduce',
  });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const response = await page.goto(origin + '/book', { waitUntil: 'domcontentloaded' });
    assert.equal(response.status(), 200);
    await page.locator('body[data-boot="READY"]').waitFor();
    await page.locator('#privacyBanner [data-choice="deny"]').click();
    await page.locator('[data-action="scroll-book"]:visible').first().click();
    const dialog = page.locator('#bookingDialog[open]');
    const service = dialog.locator('[data-service="svc_basic_1x3"]:visible');
    if (!await service.isVisible()) await dialog.locator('[data-family="cat_basic"]').click();
    await service.click();
    await dialog.locator('[data-prop="apartment"]').click();
    const next = dialog.locator('#nav [data-action="next"]');
    await next.click();
    const [quoteResponse] = await Promise.all([
      page.waitForResponse(res => res.url() === origin + '/api/v1/quotes' && res.request().method() === 'POST'),
      dialog.locator('[data-product="CLIENT_SUPPLIED"]').click(),
    ]);
    assert.ok(quoteResponse.ok(), 'The server must accept the selected service and products');
    const { quote } = await quoteResponse.json();
    assert.ok(Number.isSafeInteger(quote.grandTotalCents) && quote.grandTotalCents > 0);
    assert.equal(quote.taxLines.length, 2);
    assert.equal(quote.subtotalBeforeTaxCents + quote.taxLines.reduce((sum, tax) => sum + tax.amountCents, 0), quote.grandTotalCents);
    const total = (quote.grandTotalCents / 100).toFixed(2);
    await page.waitForFunction(expected => {
      const shown = document.getElementById('ledgerTotal')?.textContent ?? '';
      return shown.replace(/[^0-9.,]/g, '').replace(',', '.') === expected;
    }, total);
    await next.click();
    const output = process.env.BOOKING_PROOF_DIR;
    if (output) {
      await mkdir(output, { recursive: true });
      await page.screenshot({ path: join(output, 'quote-' + locale + '.png') });
    }
    await next.click();
    await page.waitForURL(url => url.origin === origin && url.pathname === '/login' && url.searchParams.get('returnTo') === '/#book');
    await page.locator('#loginEmail').waitFor();
    await page.locator('#loginPassword').waitFor();
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ locale, width, quoteStatus: quoteResponse.status(), subtotalCents: quote.subtotalBeforeTaxCents,
      taxes: quote.taxLines.map(({ name, amountCents }) => ({ name, amountCents })), totalCents: quote.grandTotalCents, reached: '/login' }));
  } finally {
    await context.close();
  }
}

async function main() {
  const origin = new URL(process.env.BOOKING_TEST_URL || 'https://r2nette.ca').origin;
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
  try {
    await verify(browser, origin, 'fr-CA', 390);
    await verify(browser, origin, 'en-CA', 1440);
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
