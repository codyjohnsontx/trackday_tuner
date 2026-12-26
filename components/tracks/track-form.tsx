'use client';

import { FormEvent, useEffect, useId, useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { useHydrated } from '@/components/ui/device-value';
import { Input } from '@/components/ui/input';
import { createTrack, updateTrack } from '@/lib/actions/tracks';
import { clearDraft, loadDraft, saveDraft } from '@/lib/drafts';
import { trackNameKey } from '@/lib/session-track';
import { describeTrackNameQuestion, type TrackNameQuestion } from '@/lib/track-lookup';
import type { Track } from '@/types';

interface TrackFormProps {
  initialTrack?: Pick<Track, 'id' | 'name' | 'location'>;
  onSuccessPath?: string;
}

/** What the rider reads when the save never reached the server or never answered. */
const SAVE_UNREACHABLE_MESSAGE = 'Could not save. Check your connection and try again.';

export function TrackForm({ initialTrack, onSuccessPath = '/tracks' }: TrackFormProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const isEditing = Boolean(initialTrack);
  const draftKey = useMemo(
    () => `track_form_${initialTrack?.id ?? 'new'}`,
    [initialTrack?.id]
  );
  const [name, setName] = useState(initialTrack?.name ?? '');
  const [location, setLocation] = useState(initialTrack?.location ?? '');
  const [errorMessage, setErrorMessage] = useState('');
  const [draftMessage, setDraftMessage] = useState('');

  // The name is one a seeded circuit already answers to: the save came back with
  // a question instead of a track, and the rider answers it here before anything
  // is written. See `askBeforeSavingTrackName`.
  // It is kept with the name that was submitted and is open only while that is
  // still the name in the field, which can be edited while a save is in flight.
  const [asked, setAsked] = useState<{ name: string; question: TrackNameQuestion } | null>(null);
  const openQuestion = asked?.name === name ? asked.question : null;
  // The name the rider answered "mine anyway" for. A retry of that save - after
  // it failed, say - is not asked a second time. Editing the name ends it, so a
  // rider whose own track could not be added can still get the offer back.
  const [keepMineFor, setKeepMineFor] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const questionRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  // Set when a save was started from the question. Its buttons are gone by the
  // time that save settles, so focus is put somewhere rather than dropped: on
  // the error when there is one, otherwise back on the Save button.
  const answeredQuestionRef = useRef(false);
  const questionTitleId = useId();
  const questionBodyId = useId();

  // A draft lives on this device, so it is restored once hydrated, while
  // rendering, and again only for a different form.
  const hydrated = useHydrated();
  const [draftReadFor, setDraftReadFor] = useState<string | null>(null);
  if (hydrated && draftReadFor !== draftKey) {
    setDraftReadFor(draftKey);
    const draft = loadDraft<{ name: string; location: string }>(draftKey);
    if (draft) {
      setName(draft.name ?? '');
      setLocation(draft.location ?? '');
      setDraftMessage('Draft restored from this device.');
    }
  }

  useEffect(() => {
    // Until the draft is read, what is on screen is not the rider's yet.
    if (draftReadFor !== draftKey) return;
    saveDraft(draftKey, { name, location });
  }, [draftKey, draftReadFor, name, location]);

  // The question replaces the Save button, so focus follows it: a keyboard or
  // screen reader user lands on the group, hears its title and text, and the
  // two answers are the next two stops. Focus alone scrolls no further than
  // the viewport's edge, under the floating nav, so the panel is centred above
  // it. Not `nearest`: that leaves a panel already in the viewport where it is.
  useEffect(() => {
    if (!openQuestion) return;
    questionRef.current?.focus({ preventScroll: true });
    questionRef.current?.scrollIntoView({ block: 'center' });
  }, [openQuestion]);

  useEffect(() => {
    // Not while the save is still in flight: the Save button is disabled until
    // it settles, and a disabled button cannot take focus.
    if (openQuestion || isPending || !answeredQuestionRef.current) return;
    answeredQuestionRef.current = false;
    const target = errorRef.current ?? formRef.current?.querySelector<HTMLElement>('button[type="submit"]');
    target?.focus();
  }, [openQuestion, errorMessage, isPending]);

  function save(addAnyway: boolean) {
    setErrorMessage('');

    startTransition(async () => {
      let result: Awaited<ReturnType<typeof createTrack>>;
      try {
        result = isEditing
          ? await updateTrack(initialTrack!.id, { name, location, addAnyway })
          : await createTrack({ name, location, addAnyway });
      } catch {
        // A thrown action would unmount the form through the error boundary and
        // take what was typed with it.
        setAsked(null);
        setErrorMessage(SAVE_UNREACHABLE_MESSAGE);
        return;
      }

      if (!result.ok) {
        if ('question' in result) {
          answeredQuestionRef.current = false;
          setAsked({ name, question: result.question });
          return;
        }
        setAsked(null);
        setErrorMessage(result.error);
        return;
      }

      // A rename stays on this page, so the question it answered has to go.
      setAsked(null);
      if (!isEditing) {
        setName('');
        setLocation('');
      }

      clearDraft(draftKey);
      router.push(onSuccessPath as never);
      router.refresh();
    });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending) return;
    save(keepMineFor !== null && keepMineFor === trackNameKey(name));
  }

  function handleKeepMine() {
    setKeepMineFor(trackNameKey(name));
    answeredQuestionRef.current = true;
    save(true);
  }

  const questionCopy = openQuestion
    ? describeTrackNameQuestion({ question: openQuestion, typed: name, isRename: isEditing })
    : null;
  // Whether the save in flight is the answer to the question.
  const savingMine = isPending && keepMineFor !== null && keepMineFor === trackNameKey(name);

  return (
    <form ref={formRef} className="space-y-3" onSubmit={handleSubmit}>
      <Input
        label="Track name"
        type="text"
        placeholder="e.g. Circuit of the Americas"
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          // The question, and any answer to it, were about the name as it was submitted.
          setAsked(null);
          setKeepMineFor(null);
        }}
        required
      />
      <Input
        label="Location (optional)"
        type="text"
        placeholder="e.g. Austin, TX"
        value={location}
        onChange={(event) => setLocation(event.target.value)}
      />

      {errorMessage ? (
        <p
          ref={errorRef}
          role="alert"
          tabIndex={-1}
          className="rounded-control text-sm text-slower focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/80"
        >
          {errorMessage}
        </p>
      ) : null}
      {draftMessage ? <p className="text-sm text-faster">{draftMessage}</p> : null}

      {questionCopy ? (
        <div
          ref={questionRef}
          role="group"
          tabIndex={-1}
          aria-labelledby={questionTitleId}
          aria-describedby={questionBodyId}
          data-testid="track-name-question"
          className="scroll-mb-[calc(6.5rem+env(safe-area-inset-bottom))] space-y-3 rounded-row bg-surface-2 p-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/80"
        >
          <div>
            <p id={questionTitleId} className="font-semibold text-signal">
              {questionCopy.title}
            </p>
            <p id={questionBodyId} className="mt-1 text-ink-dim">
              {questionCopy.body}
            </p>
          </div>
          <div className="grid gap-2">
            <Button asChild fullWidth disabled={isPending} className="text-center">
              <Link href={questionCopy.primary.href as never} onClick={() => clearDraft(draftKey)}>
                {questionCopy.primary.label}
              </Link>
            </Button>
            <Button
              type="button"
              variant="secondary"
              fullWidth
              loading={savingMine}
              disabled={isPending}
              onClick={handleKeepMine}
              className="text-center"
            >
              {savingMine ? 'Saving...' : questionCopy.keepMine}
            </Button>
          </div>
        </div>
      ) : (
        <Button type="submit" fullWidth loading={isPending}>
          {isPending ? 'Saving...' : isEditing ? 'Save Track' : 'Add Track'}
        </Button>
      )}
    </form>
  );
}
