'use client';

import { createContext, useContext, useEffect, useRef, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { pageTitleClass } from '@/components/ui/page-header';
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
 * Stands in for the whole edit page once the bike is gone but Storage has not
 * confirmed that every photo is. It takes focus, because the button the rider
 * pressed went with the page. The way back is a full page load, because the
 * delete revalidated nothing.
 */
export function VehicleDeletedPhotosLeft() {
  const noticeRef = useRef<HTMLElement>(null);
  useEffect(() => noticeRef.current?.focus(), []);

  return (
    <section ref={noticeRef} tabIndex={-1} role="alert" className="rounded-card bg-surface p-5 outline-none">
      <h1 className={pageTitleClass}>{VEHICLE_DELETED_PHOTOS_LEFT_TITLE}</h1>
      <p className="mt-2 text-sm text-ink-dim">{VEHICLE_DELETED_PHOTOS_LEFT_MESSAGE}</p>
      <Button asChild variant="secondary" fullWidth className="mt-4">
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/garage">Back to Garage</a>
      </Button>
    </section>
  );
}

const ShowPhotosLeftContext = createContext<(() => void) | null>(null);

function useShowPhotosLeft(): () => void {
  const showPhotosLeft = useContext(ShowPhotosLeftContext);
  if (!showPhotosLeft) throw new Error('VehicleDeleteForm must be inside a VehicleDeleteBoundary');
  return showPhotosLeft;
}

/**
 * Wraps everything on a bike's edit page, so a delete that leaves a photo
 * unconfirmed can replace all of it: every other control there acts on a bike
 * that no longer exists.
 */
export function VehicleDeleteBoundary({ children }: { children: ReactNode }) {
  const [photosLeft, setPhotosLeft] = useState(false);
  if (photosLeft) return <VehicleDeletedPhotosLeft />;
  return <ShowPhotosLeftContext.Provider value={() => setPhotosLeft(true)}>{children}</ShowPhotosLeftContext.Provider>;
}

/**
 * The delete for a whole bike. It takes every session logged on it, so it is
 * the one destructive action here gated on typing rather than a hold: the rider
 * has to read the name - and the counts beside it - to get the button at all.
 * It has to sit inside a `VehicleDeleteBoundary`.
 */
export function VehicleDeleteForm({ vehicleId, nickname, counts, sold = false, freePlan = false }: VehicleDeleteFormProps) {
  const router = useRouter();
  const showPhotosLeft = useShowPhotosLeft();
  const [typed, setTyped] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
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
        showPhotosLeft();
        return;
      }

      router.push('/garage');
      router.refresh();
    });
  }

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
