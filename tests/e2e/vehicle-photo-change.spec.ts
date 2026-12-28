import { test, expect, type Page } from '@playwright/test';
import { signInWith } from '@/tests/e2e/helpers/auth';
import { confirmVehicleDelete } from '@/tests/e2e/helpers/garage';
import { gotoPage } from '@/tests/e2e/helpers/navigation';
import { createTestAdminClient, hasServiceRole } from '@/tests/e2e/helpers/supabase';
import {
  createThrowawayRider,
  deleteThrowawayRider,
  type ThrowawayRider,
} from '@/tests/e2e/helpers/throwaway-rider';

/**
 * A bike's old photo leaves the public vehicle-photos bucket when the rider
 * replaces it, clears it, or deletes the bike. The unit suite drives the refusal
 * paths, which a live stack cannot be made to take on demand; this asks Storage
 * itself what is left after the real form.
 */

const NICKNAME = 'Photo Change R6';
const BUCKET = 'vehicle-photos';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function plantVehicleWithPhoto(riderId: string): Promise<string> {
  const admin = createTestAdminClient();
  const path = `${riderId}/old.png`;
  const { error: uploadError } = await admin.storage.from(BUCKET).upload(path, PNG, { contentType: 'image/png' });
  expect(uploadError, uploadError?.message).toBeNull();
  const { data, error } = await admin
    .from('vehicles')
    .insert({
      user_id: riderId,
      nickname: NICKNAME,
      type: 'motorcycle',
      photo_url: admin.storage.from(BUCKET).getPublicUrl(path).data.publicUrl,
    })
    .select('id')
    .single();
  expect(error, error?.message).toBeNull();
  return data!.id;
}

async function storedPhotoUrl(vehicleId: string): Promise<string | null> {
  const { data, error } = await createTestAdminClient().from('vehicles').select('photo_url').eq('id', vehicleId).single();
  expect(error, error?.message).toBeNull();
  return data!.photo_url;
}

async function objectsInFolder(riderId: string): Promise<string[]> {
  const { data, error } = await createTestAdminClient().storage.from(BUCKET).list(riderId);
  expect(error, error?.message).toBeNull();
  return (data ?? []).map((object) => object.name);
}

async function saveChanges(page: Page) {
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page).toHaveURL(/\/garage$/, { timeout: 20_000 });
}

test.describe("changing a bike's photo", () => {
  test.describe.configure({ timeout: 120_000 });
  test.skip(!hasServiceRole(), 'NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');

  let rider: ThrowawayRider | null = null;
  let vehicleId = '';

  test.beforeEach(async ({ page }) => {
    rider = await createThrowawayRider('vehicle-photo-change');
    vehicleId = await plantVehicleWithPhoto(rider.id);
    await signInWith(page, rider.email, rider.password);
    await gotoPage(page, `/garage/${vehicleId}/edit`);
  });

  test.afterEach(async () => {
    try {
      if (rider) {
        const left = await objectsInFolder(rider.id);
        if (left.length > 0) {
          await createTestAdminClient().storage.from(BUCKET).remove(left.map((name) => `${rider!.id}/${name}`));
        }
      }
    } finally {
      await deleteThrowawayRider(rider);
      rider = null;
    }
  });

  test('replacing it leaves only the new photo in the bucket', async ({ page }) => {
    const before = await storedPhotoUrl(vehicleId);
    const preview = page.getByRole('img', { name: 'Vehicle preview' });
    // A file chosen before React hydrates never reaches state; the blob preview
    // is the choice having been seen.
    await expect(async () => {
      await page.locator('input[type="file"]').setInputFiles([]);
      await page.locator('input[type="file"]').setInputFiles({ name: 'new.png', mimeType: 'image/png', buffer: PNG });
      await expect(preview).toHaveAttribute('src', /^blob:/, { timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    await saveChanges(page);

    expect(await objectsInFolder(rider!.id)).toEqual([expect.stringMatching(/_new\.png$/)]);
    const after = await storedPhotoUrl(vehicleId);
    expect(after).not.toBe(before);
    expect((await fetch(after!)).ok).toBe(true);
  });

  test('removing it clears the bike and empties the bucket', async ({ page }) => {
    const preview = page.getByRole('img', { name: 'Vehicle preview' });
    await expect(async () => {
      await page.getByRole('button', { name: 'Remove', exact: true }).click({ timeout: 1_000 });
      await expect(preview).toHaveCount(0, { timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    await saveChanges(page);

    expect(await storedPhotoUrl(vehicleId)).toBeNull();
    expect(await objectsInFolder(rider!.id)).toEqual([]);
  });

  test('deleting the bike empties the bucket', async ({ page }) => {
    await (await confirmVehicleDelete(page, NICKNAME)).click();
    await expect(page).toHaveURL(/\/garage$/, { timeout: 20_000 });

    expect(await objectsInFolder(rider!.id)).toEqual([]);
  });
});
