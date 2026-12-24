'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { TrackLimitNotice } from '@/components/sessions/track-limit-notice';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { deleteVehicle } from '@/lib/actions/vehicles';
import {
  VEHICLE_DELETED_PHOTOS_LEFT_MESSAGE,
  VEHICLE_DELETED_PHOTOS_LEFT_TITLE,
  describeVehicleDeletion,
  nicknameConfirmationMatches,
  type VehicleDeletionCounts,
} from '@/lib/vehicle-delete';

interface VehicleDeleteFormProps {
  vehicleId: string;
  nickname: string;
  counts: VehicleDeletionCounts;
  /** The bike was handed to a buyer, so this removes only the rider's copy (owner, TQ3). */
  sold?: boolean;
  /** The rider is on the free plan, so a sold bike's delete frees the sessions they logged on it. */
  freePlan?: boolean;
}

/**
 * Stands in for the delete form once the bike is gone but Storage has not
 * confirmed that every photo is. The way back is a full page load, because the
 * delete revalidated nothing.
 */
export function VehicleDeletedPhotosLeft() {
  return (
    <div className="space-y-4" role="alert">
      <TrackLimitNotice title={VEHICLE_DELETED_PHOTOS_LEFT_TITLE} message={VEHICLE_DELETED_PHOTOS_LEFT_MESSAGE} />
      <Button asChild variant="secondary" fullWidth>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/garage">Back to Garage</a>
      </Button>
    </div>
  );
}

/**
 * The delete for a whole bike. It takes every session logged on it, so it is
 * the one destructive action here gated on typing rather than a hold: the rider
 * has to read the name - and the counts beside it - to get the button at all.
 */
export function VehicleDeleteForm({ vehicleId, nickname, counts, sold = false, freePlan = false }: VehicleDeleteFormProps) {
  const router = useRouter();
  const [typed, setTyped] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [photosLeft, setPhotosLeft] = useState(false);
  const [isPending, startTransition] = useTransition();
  const confirmed = nicknameConfirmationMatches(typed, nickname);

  function handleDelete() {
    if (!confirmed || isPending) return;

    setErrorMessage('');
    startTransition(async () => {
      const result = await deleteVehicle(vehicleId, counts.sessionCount);
      if (!result.ok) {
        setErrorMessage(result.error);
        return;
      }
      if (result.data.sessionPhotoCleanupFailed) {
        setPhotosLeft(true);
        return;
      }

      router.push('/garage');
      router.refresh();
    });
  }

  if (photosLeft) return <VehicleDeletedPhotosLeft />;

  return (
    <div className="space-y-4">
      <p className="text-sm leading-6 text-ink">{describeVehicleDeletion(nickname, counts, { sold, freePlan })}</p>
      <Input
        label={`Type ${nickname} to confirm`}
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        disabled={isPending}
      />
      <Button
        type="button"
        variant="destructive"
        fullWidth
        onClick={handleDelete}
        loading={isPending}
        disabled={!confirmed || isPending}
      >
        {isPending ? 'Deleting…' : 'Delete vehicle'}
      </Button>
      {errorMessage ? (
        <p className="text-sm text-slower" role="alert">
          {errorMessage}
        </p>
      ) : null}
    </div>
  );
}
