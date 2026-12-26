import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('@/lib/actions/vehicles', () => ({ deleteVehicle: vi.fn() }));

const { VehicleDeletedPhotosLeft } = await import('@/components/garage/vehicle-delete-form');

// The bike is already gone here, so another delete or a retry could only fail.
describe('a bike deleted without every photo removal confirmed', () => {
  it('says so, links back to the garage, and offers nothing to retry', () => {
    const markup = renderToStaticMarkup(createElement(VehicleDeletedPhotosLeft));

    expect(markup).toContain('role="alert"');
    expect(markup).toMatch(/could not confirm that all of its photos were removed, so one may still be online/);
    expect(markup).toMatch(/<a [^>]*href="\/garage"/);
    expect(markup).not.toMatch(/<button|<input|try again/i);
  });
});
