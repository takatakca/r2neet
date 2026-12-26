import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadPending, savePending } from '../web/src/lib/checklist-offline.js';

const task = { id: 'task-a', bookingId: 'job-b', version: 3 };

afterEach(() => vi.unstubAllGlobals());

describe('offline checklist storage', () => {
  it('requires a nonempty account, booking and task before opening storage', async () => {
    const open = vi.fn();
    vi.stubGlobal('indexedDB', { open });
    await expect(loadPending(' ', 'admin', task)).rejects.toThrow('Missing checklist scope');
    await expect(loadPending('a', 'crew', { ...task, bookingId: '' })).rejects.toThrow('Missing checklist scope');
    await expect(loadPending('a', 'crew', { ...task, id: '' })).rejects.toThrow('Missing checklist scope');
    expect(open).not.toHaveBeenCalled();
  });

  it.each([-1, 1.5, NaN, Infinity])('rejects invalid task version %s', async version => {
    await expect(savePending('a', 'crew', { ...task, version }, true)).rejects.toThrow('Invalid checklist edit');
  });

  it('does not report a saved change when storage is unavailable', async () => {
    vi.stubGlobal('indexedDB', { open: () => { throw new Error('Storage unavailable'); } });
    await expect(savePending('a', 'crew', task, true)).rejects.toThrow('Storage unavailable');
  });
});
