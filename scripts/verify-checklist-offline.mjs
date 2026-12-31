// Run with node scripts/verify-checklist-offline.mjs in a disposable browser profile.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { transformWithEsbuild } from 'vite';

const file = 'web/src/lib/checklist-offline.ts';
const { code } = await transformWithEsbuild(await readFile(file, 'utf8'), file, {
  format: 'iife', globalName: 'offline', target: 'es2022',
});
const profile = await mkdtemp(join(tmpdir(), 'r2n-offline-'));
const launch = () => chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROMIUM_PATH, headless: true,
});
const task = { bookingId: 'job-synthetic', id: 'task-synthetic', version: 3, label: 'private-label' };
async function tab(context) {
  const page = await context.newPage();
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto('https://offline.invalid/');
  await page.addScriptTag({ content: code });
  await page.evaluate(t => { window.task = t; }, task);
  return page;
}

let context;
try {
  context = await launch();
  const first = await tab(context);
  await context.setOffline(true);
  const edit = await first.evaluate(() => offline.savePending('account-A', 'crew', task, true));
  assert.equal(edit.version, 3);
  await context.close();
  context = await launch();
  const a = await tab(context);
  const b = await tab(context);
  await context.setOffline(true);
  assert.deepEqual(await a.evaluate(() => offline.loadPending('account-A', 'crew', task)), edit);
  const other = await a.evaluate(() => Promise.all([
    offline.loadPending('account-B', 'crew', task),
    offline.loadPending('account-A', 'admin', task),
    offline.loadPending('account-A', 'crew', { ...task, bookingId: 'different' }),
    offline.loadPending('account-A', 'crew', { ...task, id: 'different' }),
  ]));
  assert.deepEqual(other, [undefined, undefined, undefined, undefined]);
  const disk = await a.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('r2n-pending-tasks');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('edits');
      const store = tx.objectStore('edits');
      const keys = store.getAllKeys();
      const values = store.getAll();
      tx.oncomplete = () => { db.close(); resolve({ keys: keys.result, values: values.result }); };
    };
  }));
  assert.equal(disk.keys.length, 1);
  assert.match(disk.keys[0], /^[a-f0-9]{64}$/);
  assert.deepEqual(disk.values, [{ editId: edit.editId, version: 3, completed: true }]);
  console.log('PASS restart, offline read, scope isolation and stored fields');

  const results = await Promise.allSettled([a, b].map(page => page.evaluate(id =>
    offline.savePending('account-A', 'crew', { ...task, version: 9 }, false, id), edit.editId)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.match(String(results.find(r => r.status === 'rejected').reason), /Pending edit changed/);
  const latest = await b.evaluate(() => offline.loadPending('account-A', 'crew', task));
  assert.equal(latest.version, 3);
  assert.equal(latest.completed, false);
  assert.notEqual(latest.editId, edit.editId);
  const recovered = await b.evaluate(() => offline.recoverPending('account-A', 'crew', { ...task, version: 9 }));
  assert.deepEqual(recovered, {
    editId: latest.editId, completed: false,
    observed: { id: task.id, bookingId: task.bookingId, version: 3 },
  });
  const remove = id => a.evaluate(value => offline.removePending('account-A', 'crew', task, value), id);
  assert.equal(await remove(edit.editId), false);
  assert.deepEqual(await b.evaluate(() => offline.loadPending('account-A', 'crew', task)), latest);
  assert.equal(await remove(latest.editId), true);
  assert.equal(await b.evaluate(() => offline.loadPending('account-A', 'crew', task)), undefined);
  console.log('PASS concurrent tabs, preserved version, stale and current acknowledgements');
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
