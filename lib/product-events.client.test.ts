import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { trackProductEvent } from '@/lib/product-events.client';

// The suite has no DOM, so `document` is the one attribute the root layout
// renders and this module reads. tests/e2e/demo-read-only.spec.ts proves the
// two agree in a real browser.
function renderAs(viewer: 'demo' | 'signed-in') {
  vi.stubGlobal('document', {
    documentElement: { dataset: viewer === 'demo' ? { demoMode: 'true' } : {} },
  });
}

describe('trackProductEvent', () => {
  const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));

  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends nothing in demo mode', () => {
    renderAs('demo');

    trackProductEvent('comparison_viewed', { session_id: 'session-1' });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still sends for a signed-in rider', () => {
    renderAs('signed-in');

    trackProductEvent('comparison_viewed', {
      session_id: 'session-1',
      vehicle_id: 'vehicle-1',
      properties: { baseline_session_id: 'session-0' },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/events');
    expect(init).toMatchObject({ method: 'POST', keepalive: true });
    expect(JSON.parse(init.body as string)).toEqual({
      event_id: expect.any(String),
      event_name: 'comparison_viewed',
      session_id: 'session-1',
      vehicle_id: 'vehicle-1',
      properties: { baseline_session_id: 'session-0' },
    });
  });
});
