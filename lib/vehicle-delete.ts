/**
 * What deleting a vehicle costs the rider, and the gate in front of it.
 *
 * `sessions.vehicle_id` is `on delete cascade`, and everything hanging off a
 * session cascades from it in turn, so deleting a bike deletes every session
 * ever logged on it with their laps, outcomes and change history - plus the
 * bike's baseline, its Race Engineer recommendations and what the Race
 * Engineer has learned about it. On the free plan that is also the
 * only way to swap bikes, so a rider reaches it in an ordinary moment ("I sold
 * the R6") and the confirmation has to say, in their own numbers, what goes.
 * The delete stays off until they type the bike's nickname.
 */

export const VEHICLE_DELETE_FAILED_MESSAGE =
  'This vehicle was not deleted - something went wrong on our end. Nothing was removed, so the bike and its sessions are all still here. Try again in a moment.';

export const VEHICLE_DELETE_NOT_FOUND_MESSAGE =
  'This vehicle could not be found. It may already have been deleted - check your garage.';

export const VEHICLE_DELETE_COUNT_CHANGED_MESSAGE =
  'The sessions on this vehicle changed since this page loaded, so the numbers above are out of date. Nothing was deleted - reload the page to see what would be removed now.';

export const VEHICLE_DELETE_COUNT_FAILED_MESSAGE =
  'We could not count the sessions on this vehicle, so deleting it stays off until we can say exactly what would be removed. Reload the page to try again.';

export const VEHICLE_DELETE_SESSION_PHOTOS_FAILED_MESSAGE =
  'This vehicle was not deleted - we could not remove all of its session photos, and deleting the bike first would leave them online. The bike and its sessions are still here, though some session photos may already be gone. Try again in a moment.';

export const VEHICLE_DELETE_ATTACHMENTS_FAILED_MESSAGE =
  'This vehicle was not deleted - we could not remove all of its service book receipts and photos, and deleting the bike first would leave them stored. The bike, its sessions and its service book are still here, though some session photos and attachments may already be gone. Try again in a moment.';

export const VEHICLE_DELETE_COUNT_CHANGED_AFTER_PHOTOS_MESSAGE =
  'The sessions on this vehicle changed while it was being deleted, so the bike and its sessions are still here - but its photo, session photos and service book attachments may already have been removed. Reload the page to see what would be removed now.';

export const VEHICLE_DELETE_FAILED_AFTER_PHOTOS_MESSAGE =
  'This vehicle was not deleted - something went wrong on our end. The bike and its sessions are still here, though its photo, session photos and service book attachments may already have been removed. Try again in a moment.';

export const VEHICLE_DELETE_PHOTO_FAILED_MESSAGE =
  'This vehicle was not deleted - we could not remove its photo, and deleting the bike first would leave the photo online. The bike and its sessions are still here, though some session photos and service book attachments may already be gone. Try again in a moment.';

export const VEHICLE_PHOTO_NOT_FOUND_MESSAGE =
  'This vehicle could not be found, so nothing was saved. It may have been deleted - check your garage.';

export const VEHICLE_PHOTO_SAVE_FAILED_MESSAGE =
  'Your changes were not saved - something went wrong on our end. The bike still has the photo it had. Try again in a moment.';

export const VEHICLE_PHOTO_CHANGED_MESSAGE =
  "This bike's photo was changed somewhere else while you were saving, so your changes were not saved. Reload the page and try again.";

export const VEHICLE_PHOTO_CLEAR_FAILED_MESSAGE =
  'Your changes were not saved - we could not remove the photo, and clearing it from the bike first would leave it online. Try again in a moment.';

export const VEHICLE_PHOTO_CLEAR_FAILED_AFTER_PHOTO_MESSAGE =
  'Your changes were not saved - something went wrong on our end. The photo itself has already been removed, so it may show as broken until this is saved. Try again in a moment.';

export const VEHICLE_PHOTO_REPLACE_FAILED_MESSAGE =
  'Your new photo was not saved - we could not remove the old one, and replacing it would leave the old one online. The bike still has its old photo, and your other changes were saved. Try again in a moment.';

export const VEHICLE_PHOTO_REPLACE_UNDO_FAILED_MESSAGE =
  'We could not finish replacing this photo - the old one may still be online. Your other changes were saved. Reload the page to see which photo the bike has now, then try again.';

export const VEHICLE_PHOTO_BUCKET = 'vehicle-photos';

export interface VehicleDeletionCounts {
  sessionCount: number;
  /** The sessions among them the free plan's session cap counts: not ones copied in from an earlier owner (TQ1, TQ7). */
  planSessionCount: number;
  lapCount: number;
  hasBaseline: boolean;
  recommendationCount: number;
  hasRaceEngineerMemory: boolean;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** What goes with the bike itself rather than with its sessions. */
function describeBikeRecords(counts: VehicleDeletionCounts): string[] {
  const records: string[] = [];
  if (counts.hasBaseline) records.push('the baseline setup you saved for it');
  if (counts.recommendationCount > 0) {
    records.push(
      plural(counts.recommendationCount, 'Race Engineer recommendation', 'Race Engineer recommendations') +
        ' made for it',
    );
  }
  if (counts.hasRaceEngineerMemory) records.push('everything the Race Engineer has learned about it');
  return records;
}

export interface VehicleDeletionOptions {
  /**
   * The bike was handed to a buyer (owner, TQ3): the rider's copy is read-only,
   * the buyer's is untouched by this delete, and the sessions the rider logged
   * on it still count toward their free plan until they go - which is the one
   * thing a seller is likely to be here for.
   */
  sold?: boolean;
  /** The rider is on the free plan, whose session cap the freed sessions count against. */
  freePlan?: boolean;
}

/** What a sold bike's delete does and does not reach, after the counted sentence. */
function describeSoldCopy(nickname: string, counts: VehicleDeletionCounts, freePlan: boolean): string {
  const copy = ` You handed ${nickname} over, so this removes only your copy; the new owner's is untouched.`;
  const freedCount = freePlan ? counts.planSessionCount : 0;
  if (freedCount === 0) return copy;
  const subject =
    freedCount === counts.sessionCount
      ? freedCount === 1
        ? 'That session stops'
        : 'Those sessions stop'
      : `${freedCount} of those sessions ${freedCount === 1 ? 'stops' : 'stop'}`;
  return `${copy} ${subject} counting toward your plan once ${freedCount === 1 ? 'it is' : 'they are'} gone.`;
}

/** The sentence under the heading: what goes with the bike, counted. */
export function describeVehicleDeletion(nickname: string, counts: VehicleDeletionCounts, options: VehicleDeletionOptions = {}): string {
  const records = describeBikeRecords(counts);
  const alsoRecords = records.length > 0 ? ` It also deletes ${joinList(records)}.` : '';
  const soldCopy = options.sold ? describeSoldCopy(nickname, counts, options.freePlan ?? false) : '';

  if (counts.sessionCount === 0) {
    return records.length > 0
      ? `Deleting ${nickname} removes it from your garage. No sessions are logged on it.${alsoRecords}${soldCopy} This cannot be undone.`
      : `Deleting ${nickname} removes it from your garage. No sessions are logged on it, so nothing else is lost.${soldCopy} This cannot be undone.`;
  }

  const sessions =
    counts.sessionCount === 1
      ? 'the 1 session'
      : counts.sessionCount === 2
        ? 'both sessions'
        : `all ${plural(counts.sessionCount, 'session', 'sessions')}`;
  const laps = counts.lapCount > 0 ? ` and ${plural(counts.lapCount, 'lap time', 'lap times')}` : '';
  return `Deleting ${nickname} also deletes ${sessions} you logged on it${laps}, with their setups, notes and outcomes.${alsoRecords}${soldCopy} This cannot be undone.`;
}

function foldNickname(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Whether what the rider typed is the bike's nickname.
 *
 * Case and spacing are folded because a phone keyboard capitalises the first
 * letter on its own; the gate is there to make the rider read the name, not to
 * fail them on autocorrect.
 */
export function nicknameConfirmationMatches(typed: string, nickname: string): boolean {
  const key = foldNickname(nickname);
  return key !== '' && foldNickname(typed) === key;
}
