import { afterEach, describe, expect, it, vi } from 'vitest';
import { syncChecklistTask } from '../web/src/lib/api.js';

const observed = {
  id: 'task-a', bookingId: 'job-b', version: 3, label: 'Check', required: true, completedAt: null,
};

afterEach(() => vi.unstubAllGlobals());

describe('checklist synchronization', () => {
  it.each(['admin', 'crew'] as const)('refreshes a %s conflict once without reapplying it', async role => {
    const fresh = { ...observed, version: 5 };
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: { code: 'TASK_VERSION_CONFLICT' } }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ tasks: [fresh] }));
    vi.stubGlobal('fetch', fetch);
    const route = role === 'crew' ? 'crew/jobs' : 'admin/bookings';
    const path = `/api/v1/${route}/job-b/checklist`;
    expect(await syncChecklistTask(role, observed, true)).toEqual({ kind: 'conflict', tasks: [fresh] });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenNthCalledWith(1, path + '/task-a', expect.objectContaining({
      method: 'PATCH', credentials: 'same-origin',
      body: JSON.stringify({ completed: true, expectedVersion: 3 }),
    }));
    expect(fetch).toHaveBeenNthCalledWith(2, path, expect.objectContaining({ cache: 'no-store' }));
  });

  it('returns the saved server version', async () => {
    const saved = { ...observed, completedAt: '2026-12-26T16:00:00Z', version: 4 };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(saved)));
    expect(await syncChecklistTask('crew', observed, true)).toEqual({ kind: 'saved', task: saved });
  });

  it('does not retry a locked job', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ error: { code: 'CHECKLIST_LOCKED' } }, { status: 409 }));
    vi.stubGlobal('fetch', fetch);
    await expect(syncChecklistTask('crew', observed, true)).rejects.toMatchObject({ code: 'CHECKLIST_LOCKED' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
