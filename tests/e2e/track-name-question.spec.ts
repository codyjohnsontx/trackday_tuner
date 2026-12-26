import { test, expect, type Locator, type Page } from '@playwright/test';
import { signInWith } from '@/tests/e2e/helpers/auth';
import { gotoPage } from '@/tests/e2e/helpers/navigation';
import { createTestAdminClient, expectRows, hasServiceRole } from '@/tests/e2e/helpers/supabase';
import {
  createThrowawayRider,
  deleteThrowawayRider,
  type ThrowawayRider,
} from '@/tests/e2e/helpers/throwaway-rider';
import { getFreePlanLimit, getFreePlanLimitMessage } from '@/lib/plans';

/**
 * A rider adds or renames a track of their own, and the name is one a seeded
 * circuit already answers to.
 *
 * The Tracks page saved whatever it was handed, so "Road America" typed there
 * became a second Road America beside the seeded one. Now the save comes back
 * with a question first: use the circuit the app has, or say it is a different
 * place and keep what was typed. lib/actions/tracks.test.ts and
 * tests/db/seeded-circuit-name-question.spec.ts lock the rule and the lookup;
 * this is the walk - what is on screen, where focus goes, and what the
 * database holds after each answer.
 *
 * Each test has its own throwaway rider: the tracks they add carry seeded
 * names on purpose, and a free rider's cap is part of what is tested.
 */

const FREE_TRACK_LIMIT = getFreePlanLimit('tracks');

test.describe('a custom track under a seeded circuit\'s name', () => {
  test.describe.configure({ timeout: 120_000 });
  test.skip(!hasServiceRole(), 'NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required to make a rider and read their tracks');

  let rider: ThrowawayRider | null = null;

  test.beforeEach(async ({ page }) => {
    rider = await createThrowawayRider('track-name-question');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await signInWith(page, rider.email, rider.password);
  });

  test.afterEach(async () => {
    await deleteThrowawayRider(rider);
    rider = null;
  });

  async function ownTracks() {
    return expectRows(
      await createTestAdminClient()
        .from('tracks')
        .select('id, name, location')
        .eq('created_by', rider!.id)
        .order('created_at', { ascending: true }),
      'reading the rider\'s own tracks',
    );
  }

  async function addOwnTracks(names: string[]) {
    const { data, error } = await createTestAdminClient()
      .from('tracks')
      .insert(names.map((name) => ({ name, is_seeded: false, created_by: rider!.id })))
      .select('id, name');
    expect(error, error?.message).toBeNull();
    return data!;
  }

  async function seededTrackId(name: string) {
    const rows = expectRows(
      await createTestAdminClient().from('tracks').select('id').eq('is_seeded', true).eq('name', name),
      `reading the seeded ${name}`,
    );
    expect(rows).toHaveLength(1);
    return rows[0].id;
  }

  /** Controlled inputs: anything typed before React hydrates is discarded. */
  async function fillTrackForm(page: Page, name: string, location?: string) {
    const nameField = page.getByLabel('Track name');
    await expect(async () => {
      await nameField.fill(name);
      await expect(nameField).toHaveValue(name);
    }).toPass({ timeout: 10_000 });
    if (location !== undefined) await page.getByLabel('Location (optional)').fill(location);
  }

  const question = (page: Page) => page.getByTestId('track-name-question');

  async function expectTouchTarget(target: Locator) {
    const box = await target.boundingBox();
    expect(box, 'the answer is on screen').not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    // Where the question left the page, with nothing scrolled here: on a phone
    // the second answer used to open under the floating nav, which took the tap.
    await expect
      .poll(
        () =>
          target.evaluate((element) => {
            const { left, top, width, height } = element.getBoundingClientRect();
            return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
          }),
        { message: 'a tap at the middle of the answer reaches it', timeout: 5_000 },
      )
      .toBe(true);
  }

  test('offers the seeded circuit before anything is saved, and using it adds nothing', async ({ page }) => {
    const roadAmericaId = await seededTrackId('Road America');
    await gotoPage(page, '/tracks/new');
    await fillTrackForm(page, 'road america', 'Elkhart Lake');
    await page.getByRole('button', { name: 'Add Track' }).click();

    const offer = question(page);
    await expect(offer).toBeVisible();
    await expect(offer).toBeFocused();
    await expect(offer).toHaveAccessibleName('Road America is already in the track list');
    await expect(offer).toHaveAccessibleDescription(
      'Road America (Plymouth, Wisconsin) is a circuit the app already has. Use it, or add yours if it is a different place.',
    );
    // The question stands where the Save button was, so there is one decision on screen.
    await expect(page.getByRole('button', { name: 'Add Track' })).toHaveCount(0);

    const useIt = offer.getByRole('link', { name: 'Use Road America' });
    const keepMine = offer.getByRole('button', { name: 'Different place, add mine anyway' });
    await expectTouchTarget(useIt);
    await expectTouchTarget(keepMine);

    // Nothing was written, and nothing typed was taken away.
    expect(await ownTracks()).toEqual([]);
    await expect(page.getByLabel('Track name')).toHaveValue('road america');
    await expect(page.getByLabel('Location (optional)')).toHaveValue('Elkhart Lake');

    await useIt.click();
    await expect(page).toHaveURL(new RegExp(`/tracks/${roadAmericaId}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Road America' })).toBeVisible();
    expect(await ownTracks()).toEqual([]);
  });

  test('names the circuit a typed alias means', async ({ page }) => {
    await gotoPage(page, '/tracks/new');
    await fillTrackForm(page, 'COTA');
    await page.getByRole('button', { name: 'Add Track' }).click();

    const offer = question(page);
    await expect(offer).toHaveAccessibleName('Circuit of the Americas is already in the track list');
    await expect(offer).toContainText('"COTA" is another name for Circuit of the Americas (Austin, Texas)');
    await expect(offer.getByRole('link', { name: 'Use Circuit of the Americas' })).toBeVisible();
    expect(await ownTracks()).toEqual([]);
  });

  test('saves what was typed, once, when the rider says it is a different place', async ({ page }) => {
    await gotoPage(page, '/tracks/new');
    await fillTrackForm(page, 'MotorSport Ranch', 'Angleton, Texas');
    await page.getByRole('button', { name: 'Add Track' }).click();

    const offer = question(page);
    await expect(offer).toContainText('MotorSport Ranch (Cresson, Texas)');
    await offer.getByRole('button', { name: 'Different place, add mine anyway' }).click();

    await expect(page).toHaveURL(/\/tracks$/);
    const tracks = await ownTracks();
    expect(tracks.map(({ name, location }) => ({ name, location }))).toEqual([
      { name: 'MotorSport Ranch', location: 'Angleton, Texas' },
    ]);
  });

  test('answers from the keyboard: focus lands on the question and Enter on an answer takes it', async ({ page }) => {
    await gotoPage(page, '/tracks/new');
    await fillTrackForm(page, 'Road America');
    await page.getByLabel('Track name').press('Enter');

    const offer = question(page);
    await expect(offer).toBeFocused();

    // The two answers are the next stops. A browser that does not tab to links
    // goes straight to the button, so this walks until it gets there.
    const keepMine = offer.getByRole('button', { name: 'Different place, add mine anyway' });
    await expect(async () => {
      await page.keyboard.press('Tab');
      await expect(keepMine).toBeFocused({ timeout: 500 });
    }).toPass({ intervals: [0, 0], timeout: 5_000 });
    await page.keyboard.press('Enter');

    await expect(page).toHaveURL(/\/tracks$/);
    expect((await ownTracks()).map((track) => track.name)).toEqual(['Road America']);
  });

  test('adds a track no circuit is named like without asking', async ({ page }) => {
    await gotoPage(page, '/tracks/new');
    await fillTrackForm(page, 'Angleton Kart Track');
    await page.getByRole('button', { name: 'Add Track' }).click();

    await expect(page).toHaveURL(/\/tracks$/);
    await expect(question(page)).toHaveCount(0);
    expect((await ownTracks()).map((track) => track.name)).toEqual(['Angleton Kart Track']);
  });

  test('withdraws the question when the name is changed, and asks again for the next one', async ({ page }) => {
    await gotoPage(page, '/tracks/new');
    await fillTrackForm(page, 'Road America');
    await page.getByRole('button', { name: 'Add Track' }).click();
    await expect(question(page)).toBeVisible();

    await page.getByLabel('Track name').fill('Road Atlanta');
    await expect(question(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Add Track' }).click();

    await expect(question(page)).toHaveAccessibleName(/^(Michelin Raceway )?Road Atlanta is already in the track list$/);
    expect(await ownTracks()).toEqual([]);
  });

  test('does not put a late question to a name typed while the save was in flight', async ({ page }) => {
    await gotoPage(page, '/tracks/new');
    await fillTrackForm(page, 'COTA');

    // Hold the save (a POST to the page's own URL) until the name has been edited.
    let release = () => {};
    const edited = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/tracks/new', async (route) => {
      if (route.request().method() === 'POST') await edited;
      await route.continue();
    });
    const submitted = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/tracks/new'));
    await page.getByRole('button', { name: 'Add Track' }).click();
    await submitted;
    await page.getByLabel('Track name').fill('Road America');
    release();

    // The Save button is back once the answer has landed, and COTA's question is not asked.
    await expect(page.getByRole('button', { name: 'Add Track' })).toBeEnabled();
    await expect(question(page)).toHaveCount(0);
    await expect(page.getByLabel('Track name')).toHaveValue('Road America');

    // The new name gets its own check rather than COTA's answer.
    await page.getByRole('button', { name: 'Add Track' }).click();
    await expect(question(page)).toHaveAccessibleName('Road America is already in the track list');
    expect(await ownTracks()).toEqual([]);
  });

  test('asks before a rename onto a circuit\'s name, and not when the track keeps its own', async ({ page }) => {
    const [track] = await addOwnTracks(['PW Local Loop']);
    await gotoPage(page, `/tracks/${track.id}`);
    await fillTrackForm(page, 'Road America');
    await page.getByRole('button', { name: 'Save Track' }).click();

    const offer = question(page);
    await expect(offer).toBeFocused();
    await expect(offer).toHaveAccessibleName('Road America is already in the track list');
    await expect(offer).toContainText('your track keeps the name it has now');
    await expect(offer).toContainText('Sessions already on your track stay on it either way.');
    await expectTouchTarget(offer.getByRole('link', { name: 'Use Road America' }));
    await expectTouchTarget(offer.getByRole('button', { name: 'Different place, rename mine anyway' }));
    expect((await ownTracks()).map((row) => row.name)).toEqual(['PW Local Loop']);

    await offer.getByRole('button', { name: 'Different place, rename mine anyway' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Road America' })).toBeVisible();
    await expect(question(page)).toHaveCount(0);
    // The page stays, so focus goes back to the form's Save rather than nowhere.
    await expect(page.getByRole('button', { name: 'Save Track' })).toBeFocused();
    expect((await ownTracks()).map((row) => row.name)).toEqual(['Road America']);

    // It is now a track that shares a circuit's name. Saving it again under that
    // name - a location edit, a change of case - is not a new claim on the name.
    await fillTrackForm(page, 'road america', 'Elkhart Lake, WI');
    await page.getByRole('button', { name: 'Save Track' }).click();
    await expect(page.getByText('Elkhart Lake, WI', { exact: true })).toBeVisible();
    await expect(question(page)).toHaveCount(0);
    expect((await ownTracks()).map(({ name, location }) => ({ name, location }))).toEqual([
      { name: 'road america', location: 'Elkhart Lake, WI' },
    ]);
  });

  test('leaves the track as it was when a rename is answered with the seeded circuit', async ({ page }) => {
    const roadAmericaId = await seededTrackId('Road America');
    const [track] = await addOwnTracks(['PW Local Loop']);
    await gotoPage(page, `/tracks/${track.id}`);
    await fillTrackForm(page, 'Road America');
    await page.getByRole('button', { name: 'Save Track' }).click();

    await question(page).getByRole('link', { name: 'Use Road America' }).click();
    await expect(page).toHaveURL(new RegExp(`/tracks/${roadAmericaId}$`));
    expect((await ownTracks()).map((row) => row.name)).toEqual(['PW Local Loop']);

    // The rename that was turned down is not waiting in a draft either.
    await gotoPage(page, `/tracks/${track.id}`);
    await expect(page.getByLabel('Track name')).toHaveValue('PW Local Loop');
  });

  test('offers the circuit to a rider who reached the track cap, and keeps their text when their own cannot be added', async ({ page }) => {
    const roadAmericaId = await seededTrackId('Road America');
    // One short of the cap when the form opens, at it by the time it is submitted:
    // at the cap the page serves the plan notice instead of the form.
    await addOwnTracks(Array.from({ length: FREE_TRACK_LIMIT - 1 }, (_, index) => `PW Cap Track ${index + 1}`));
    await gotoPage(page, '/tracks/new');
    await fillTrackForm(page, 'Road America', 'Elkhart Lake');
    await addOwnTracks(['PW Cap Track Last']);

    await page.getByRole('button', { name: 'Add Track' }).click();
    const offer = question(page);
    await expect(offer).toHaveAccessibleName('Road America is already in the track list');

    // Their own cannot be added: the save fails, says why, and takes nothing typed.
    await offer.getByRole('button', { name: 'Different place, add mine anyway' }).click();
    const alert = page.getByRole('alert').filter({ hasText: getFreePlanLimitMessage('tracks') });
    await expect(alert).toBeVisible();
    await expect(alert).toBeFocused();
    await expect(question(page)).toHaveCount(0);
    await expect(page.getByLabel('Track name')).toHaveValue('Road America');
    await expect(page.getByLabel('Location (optional)')).toHaveValue('Elkhart Lake');
    expect(await ownTracks()).toHaveLength(FREE_TRACK_LIMIT);

    // A retry of that save is not asked the question a second time.
    await page.getByRole('button', { name: 'Add Track' }).click();
    await expect(alert).toBeVisible();
    await expect(question(page)).toHaveCount(0);

    // Touching the name brings the offer back, and the cap does not stand in its way.
    await page.getByLabel('Track name').fill('Road America ');
    await page.getByRole('button', { name: 'Add Track' }).click();
    await question(page).getByRole('link', { name: 'Use Road America' }).click();
    await expect(page).toHaveURL(new RegExp(`/tracks/${roadAmericaId}$`));
    expect(await ownTracks()).toHaveLength(FREE_TRACK_LIMIT);
  });

  test('keeps what was typed when the save never reaches the server', async ({ page }) => {
    await gotoPage(page, '/tracks/new');
    await fillTrackForm(page, 'MotorSport Ranch', 'Angleton, Texas');
    await page.getByRole('button', { name: 'Add Track' }).click();
    const offer = question(page);
    await expect(offer).toBeVisible();

    // The server action is a POST to the page's own URL.
    await page.route('**/tracks/new', (route) =>
      route.request().method() === 'POST' ? route.abort('connectionfailed') : route.continue(),
    );
    await offer.getByRole('button', { name: 'Different place, add mine anyway' }).click();

    const alert = page.getByRole('alert').filter({ hasText: 'Could not save. Check your connection and try again.' });
    await expect(alert).toBeVisible();
    await expect(page.getByLabel('Track name')).toHaveValue('MotorSport Ranch');
    await expect(page.getByLabel('Location (optional)')).toHaveValue('Angleton, Texas');
    expect(await ownTracks()).toEqual([]);

    // Once the connection is back the same save goes through, without the question again.
    await page.unroute('**/tracks/new');
    await page.getByRole('button', { name: 'Add Track' }).click();
    await expect(page).toHaveURL(/\/tracks$/);
    expect((await ownTracks()).map(({ name, location }) => ({ name, location }))).toEqual([
      { name: 'MotorSport Ranch', location: 'Angleton, Texas' },
    ]);
  });
});
