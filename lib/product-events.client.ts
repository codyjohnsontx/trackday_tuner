'use client';

import type { Json, ProductEventName } from '@/types/supabase';

export type ProductEventProperties = { [key: string]: Json | undefined };

export function trackProductEvent(
  eventName: ProductEventName,
  details: { session_id?: string; vehicle_id?: string; properties?: ProductEventProperties } = {},
) {
  if (eventName === 'beta_signup_completed') return;
  // The demo is not an account and `/api/events` answers it with a 403. Its
  // cookie is httpOnly, so the root layout marks the page instead.
  if (document.documentElement.dataset.demoMode) return;
  void fetch('/api/events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    keepalive: true,
    body: JSON.stringify({ event_id: crypto.randomUUID(), event_name: eventName, ...details }),
  }).catch(() => undefined);
}
