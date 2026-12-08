'use client';

// The call log buttons: Ordered, Will order, Talked, Sent a message, No answer, Not interested and Snooze (with
// a day), plus an optional note, and above them the message buttons (E-mail, WhatsApp, Copy message) with the
// "Log: Sent a message" hint. TodayList keeps a logged salon in its place as "Logged. Undo" for
// TODAY_RULES.undoMinutes minutes (the server list no longer has it); CustomerCallForm does the same on a
// customer page.

import Link from 'next/link';
import { useEffect, useId, useRef, useState, useTransition, type ReactNode } from 'react';
import { logContactAction, undoContactAction, type LogContactResult } from '@/app/today/actions';
import { CONTACT_OUTCOME_LABELS, TODAY_EMPTY_TEXT, TODAY_RULES, snoozeError, snoozeRange, type ContactOutcome } from '@/lib/today-logic';
import {
  dayText,
  loggedText,
  messageHintText,
  NO_MESSAGE_ADDRESS_TEXT,
  OUTCOME_BUTTONS,
  type MessageChannel,
  type MessageLinks,
} from './format';

export type LoggedCall = Extract<LogContactResult, { ok: true }>;

const failed = (caught: unknown, fallback: string) => (caught instanceof Error && caught.message ? caught.message : fallback);

/**
 * E-mail / WhatsApp / Copy message for one salon, with the prefilled Dutch message. Opening a link or copying
 * logs nothing: afterwards a one-line hint offers "Log: Sent a message" (onLog), when the user may log calls.
 * Copy uses the clipboard; where that is blocked (no permission, not https) the message is shown selected in
 * a text box to copy by hand.
 */
export function MessageButtons({
  links,
  customerName,
  onLog,
  logDisabled = false,
  logBusy = false,
  logError = null,
}: {
  links: MessageLinks;
  customerName: string;
  /** Logs the outcome "Sent a message". Absent: no hint button (the user cannot log calls). */
  onLog?: () => void;
  logDisabled?: boolean;
  logBusy?: boolean;
  /** Why "Log: Sent a message" failed (e.g. database update 005 missing): shown right under that button. */
  logError?: string | null;
}) {
  const id = useId();
  const [channel, setChannel] = useState<MessageChannel | null>(null);
  const [preview, setPreview] = useState(false);
  // Bumped when copying fell back to "copy by hand": select the shown text again.
  const [selectText, setSelectText] = useState(0);
  const textRef = useRef<HTMLTextAreaElement>(null);

  // Copy by hand: select the text so Ctrl+C (or a long press) is all that is left.
  useEffect(() => {
    if (!selectText) return;
    textRef.current?.focus();
    textRef.current?.select();
  }, [selectText]);

  async function copy() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('No clipboard');
      await navigator.clipboard.writeText(links.body);
      setChannel('copied');
    } catch {
      setChannel('copy_by_hand');
      setPreview(true);
      setSelectText((n) => n + 1);
    }
  }

  const showText = preview;
  return (
    <div className="td-message" role="group" aria-label={`Send ${customerName} a message`}>
      <div className="td-message-row">
        <span className="td-message-label" aria-hidden="true">Message</span>
        {links.mailto ? (
          <a className="btn small ghost" href={links.mailto} aria-label={`E-mail ${customerName}`} onClick={() => setChannel('email')}>
            E-mail
          </a>
        ) : null}
        {links.whatsapp ? (
          <a
            className="btn small ghost"
            href={links.whatsapp}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`WhatsApp ${customerName} (opens WhatsApp or a new tab)`}
            onClick={() => setChannel('whatsapp')}
          >
            WhatsApp
          </a>
        ) : null}
        <button type="button" className="btn small ghost" onClick={copy}>
          Copy message
        </button>
        <button
          type="button"
          className="btn small quiet"
          aria-expanded={showText}
          aria-controls={`${id}-text`}
          onClick={() => setPreview((open) => !open)}
        >
          {showText ? 'Hide message' : 'See message'}
        </button>
      </div>
      {!links.mailto && !links.whatsapp ? <p className="sub td-message-none">{NO_MESSAGE_ADDRESS_TEXT}</p> : null}

      {showText ? (
        <div className="td-field td-message-text" id={`${id}-text`}>
          <p className="td-message-subject">
            <span className="muted">Subject:</span> {links.subject}
          </p>
          <label htmlFor={`${id}-body`}>Message</label>
          <textarea id={`${id}-body`} ref={textRef} readOnly rows={Math.min(14, links.body.split('\n').length + 1)} value={links.body} />
        </div>
      ) : null}

      {/* The live region stays in the page, so the hint is read out when it appears. */}
      <div className={channel ? 'td-message-hint' : 'td-message-hint is-empty'}>
        <span role="status" aria-live="polite">{channel ? messageHintText(channel, Boolean(onLog)) : ''}</span>
        {channel && onLog ? (
          <button type="button" className="btn small" disabled={logDisabled} aria-busy={logBusy} onClick={onLog}>
            Log: {CONTACT_OUTCOME_LABELS.messaged}
          </button>
        ) : null}
      </div>
      {logError && onLog ? <p className="td-error td-message-error" role="alert">{logError}</p> : null}
    </div>
  );
}

export function OutcomeButtons({
  customerKey,
  customerName,
  today,
  disabledText,
  message = null,
  onLogged,
}: {
  customerKey: string;
  customerName: string;
  /** 'YYYY-MM-DD' of the page (Europe/Amsterdam), for the snooze range. */
  today: string;
  /** When set, the buttons are disabled and this text says why. */
  disabledText?: string | null;
  /** The message buttons (e-mail, WhatsApp, copy) shown above the outcome buttons, when given. */
  message?: MessageLinks | null;
  onLogged: (call: LoggedCall) => void;
}) {
  const id = useId();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState<ContactOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The hint's "Log: Sent a message" failed: its error is shown under that button, not below the outcome buttons.
  const [errorFromHint, setErrorFromHint] = useState(false);
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const range = snoozeRange(today);
  const [snoozing, setSnoozing] = useState(false);
  const [snoozeDay, setSnoozeDay] = useState(range.defaultDay);
  const disabled = pending || Boolean(disabledText);

  function submit(outcome: ContactOutcome, fromHint = false) {
    setErrorFromHint(fromHint);
    if (outcome === 'snoozed') {
      const problem = snoozeError(snoozeDay, today);
      if (problem) {
        setError(problem);
        return;
      }
    }
    setError(null);
    setBusy(outcome);
    startTransition(async () => {
      try {
        const result = await logContactAction({
          customerKey,
          outcome,
          note,
          snoozeUntil: outcome === 'snoozed' ? snoozeDay : null,
        });
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setNote('');
        setNoteOpen(false);
        setSnoozing(false);
        setSnoozeDay(range.defaultDay);
        onLogged(result);
      } catch (caught) {
        setError(failed(caught, 'Could not save the call'));
      } finally {
        setBusy(null);
      }
    });
  }

  return (
    <div className="td-actions" role="group" aria-label={`Log the call with ${customerName}`}>
      {message ? (
        <MessageButtons
          links={message}
          customerName={customerName}
          onLog={() => submit('messaged', true)}
          logDisabled={disabled}
          logBusy={busy === 'messaged'}
          logError={errorFromHint ? error : null}
        />
      ) : null}
      <div className="td-buttons">
        {OUTCOME_BUTTONS.map((outcome) => (
          <button
            key={outcome}
            type="button"
            className="btn small ghost"
            disabled={disabled}
            aria-busy={busy === outcome}
            onClick={() => submit(outcome)}
          >
            {CONTACT_OUTCOME_LABELS[outcome]}
          </button>
        ))}
        <button
          type="button"
          className="btn small quiet"
          disabled={disabled}
          aria-expanded={snoozing}
          aria-controls={`${id}-snooze`}
          onClick={() => {
            setError(null);
            setSnoozing((open) => !open);
          }}
        >
          Snooze…
        </button>
        <button
          type="button"
          className="btn small quiet"
          disabled={disabled}
          aria-expanded={noteOpen}
          aria-controls={`${id}-note-field`}
          onClick={() => setNoteOpen((open) => !open)}
        >
          {noteOpen ? 'Hide note' : note.trim() ? 'Edit note' : 'Add note'}
        </button>
      </div>

      {snoozing ? (
        <div className="td-snooze" id={`${id}-snooze`}>
          <div className="td-field">
            <label htmlFor={`${id}-day`}>Call again on</label>
            <input
              id={`${id}-day`}
              type="date"
              min={range.min}
              max={range.max}
              value={snoozeDay}
              disabled={disabled}
              onChange={(event) => setSnoozeDay(event.target.value)}
            />
          </div>
          <button type="button" className="btn small" disabled={disabled} aria-busy={busy === 'snoozed'} onClick={() => submit('snoozed')}>
            Snooze{snoozeError(snoozeDay, today) ? '' : ` until ${dayText(snoozeDay, today)}`}
          </button>
          <button type="button" className="btn small quiet" disabled={pending} onClick={() => setSnoozing(false)}>
            Cancel
          </button>
        </div>
      ) : null}

      {noteOpen ? (
        <div className="td-field td-note" id={`${id}-note-field`}>
          <label htmlFor={`${id}-note`}>Note <span className="muted">(optional, saved with the next button you press)</span></label>
          <input
            id={`${id}-note`}
            type="text"
            maxLength={TODAY_RULES.noteMaxLength}
            value={note}
            disabled={disabled}
            placeholder="For example: call back after the holidays"
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
      ) : null}

      {disabledText ? <p className="sub td-disabled">{disabledText}</p> : null}
      {error && !(errorFromHint && message) ? <p className="td-error" role="alert">{error}</p> : null}
    </div>
  );
}

/**
 * "Logged: Talked. Back on the list on 15 Dec. Undo" (Undo only while the server still allows it).
 * With focusOnMount it takes the keyboard focus when it appears (its Undo button, else itself), because the
 * button that was pressed has just left the page.
 */
export function LoggedNotice({
  call,
  name,
  today,
  loggedAt,
  focusOnMount = false,
  onUndone,
}: {
  call: LoggedCall;
  /** Shown before the text on the Today list (the card is gone there). */
  name?: string;
  today: string;
  /** Date.now() when it was logged. */
  loggedAt: number;
  focusOnMount?: boolean;
  onUndone: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [canUndo, setCanUndo] = useState(true);
  const boxRef = useRef<HTMLDivElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);

  // Only on mount: a refresh of the page must not pull the focus back here.
  const focusFirst = useRef(focusOnMount);
  useEffect(() => {
    if (!focusFirst.current) return;
    focusFirst.current = false;
    (undoRef.current ?? boxRef.current)?.focus();
  }, []);

  // A little before the server's limit, so the button does not offer what the server would refuse.
  useEffect(() => {
    const left = loggedAt + TODAY_RULES.undoMinutes * 60 * 1000 - 5000 - Date.now();
    if (left <= 0) {
      setCanUndo(false);
      return;
    }
    const timer = window.setTimeout(() => setCanUndo(false), left);
    return () => window.clearTimeout(timer);
  }, [loggedAt]);

  return (
    <div className="td-logged" ref={boxRef} tabIndex={-1}>
      <span className="td-logged-text">
        {name ? <strong>{name}: </strong> : null}
        {loggedText(call.outcome, call.hideUntil, today)}
      </span>
      {canUndo ? (
        <button
          ref={undoRef}
          type="button"
          className="btn small ghost"
          disabled={pending}
          aria-busy={pending}
          aria-label={name ? `Undo the call with ${name}` : 'Undo this call'}
          onClick={() => {
            setError(null);
            startTransition(async () => {
              try {
                const result = await undoContactAction(call.id);
                if (!result.ok) {
                  setError(result.error);
                  setCanUndo(false);
                  // The Undo button is gone: keep the focus on the notice that now says why.
                  boxRef.current?.focus();
                  return;
                }
                onUndone();
              } catch (caught) {
                setError(failed(caught, 'Could not undo the call'));
              }
            });
          }}
        >
          Undo
        </button>
      ) : null}
      {error ? <span className="td-error" role="alert">{error}</span> : null}
    </div>
  );
}

export type TodayListItem = {
  /** Sales customer_key. */
  key: string;
  name: string;
  /** The card body, rendered on the server (TaskCard). */
  card: ReactNode;
  /** The prefilled message and its links (messageLinks), for the E-mail / WhatsApp / Copy buttons. */
  message?: MessageLinks | null;
};

type LoggedEntry = { key: string; name: string; index: number; call: LoggedCall; at: number };

/**
 * The ranked task cards with their buttons. A logged salon leaves the list and leaves "Logged. Undo" in its
 * place; the page is refreshed by the action, so the list itself always comes from the server.
 * Focus: after a log it moves to the new notice's Undo button; after an undo to the salon's card once the
 * refreshed list has it again (the list itself until then).
 */
export function TodayList({
  items,
  today,
  canLog,
  disabledText,
  label,
  emptyText = TODAY_EMPTY_TEXT,
  hiddenHref = null,
}: {
  items: TodayListItem[];
  today: string;
  /** The user may log calls (sales.contact). */
  canLog: boolean;
  /** Set when the call log table is missing: the buttons show this and stay disabled. */
  disabledText: string | null;
  label: string;
  /** Text of the empty list (todayEmptyText). */
  emptyText?: string;
  /** Link to the salons that are off the list for now, shown with the empty list. */
  hiddenHref?: string | null;
}) {
  const [logged, setLogged] = useState<LoggedEntry[]>([]);
  const [message, setMessage] = useState('');
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const cards = useRef(new Map<string, HTMLElement>());

  // After an undo: focus the salon's card as soon as the (refreshed) list shows it again.
  useEffect(() => {
    if (!focusKey) return;
    const card = cards.current.get(focusKey);
    if (card) {
      card.focus();
      setFocusKey(null);
    }
  }, [focusKey, items]);

  const loggedKeys = new Set(logged.map((entry) => entry.key));
  const rows: Array<{ kind: 'task'; item: TodayListItem } | { kind: 'logged'; entry: LoggedEntry }> = items
    .filter((item) => !loggedKeys.has(item.key))
    .map((item) => ({ kind: 'task', item }));
  for (const entry of [...logged].sort((a, b) => a.index - b.index)) {
    rows.splice(Math.min(entry.index, rows.length), 0, { kind: 'logged', entry });
  }

  return (
    <>
      <p className="visually-hidden" role="status" aria-live="polite">{message}</p>
      {rows.length ? (
        <ol className="td-tasks" aria-label={label} ref={listRef} tabIndex={-1}>
          {rows.map((row, index) =>
            row.kind === 'logged' ? (
              <li key={`logged-${row.entry.key}`} className="td-item is-logged">
                <LoggedNotice
                  call={row.entry.call}
                  name={row.entry.name}
                  today={today}
                  loggedAt={row.entry.at}
                  focusOnMount
                  onUndone={() => {
                    setLogged((list) => list.filter((entry) => entry.key !== row.entry.key));
                    setMessage(`Undone. ${row.entry.name} is back on the list.`);
                    setFocusKey(row.entry.key);
                    // Until the refreshed list has the card again, keep the focus in the list.
                    listRef.current?.focus();
                  }}
                />
              </li>
            ) : (
              <li key={row.item.key} className="td-item">
                <article
                  className="td-task"
                  aria-label={row.item.name}
                  tabIndex={-1}
                  ref={(element) => {
                    if (element) cards.current.set(row.item.key, element);
                    else cards.current.delete(row.item.key);
                  }}
                >
                  {row.item.card}
                  {!canLog && row.item.message ? (
                    <div className="td-actions">
                      <MessageButtons links={row.item.message} customerName={row.item.name} />
                    </div>
                  ) : null}
                  {canLog ? (
                    <OutcomeButtons
                      customerKey={row.item.key}
                      customerName={row.item.name}
                      today={today}
                      disabledText={disabledText}
                      message={row.item.message}
                      onLogged={(call) => {
                        setLogged((list) => [
                          ...list.filter((entry) => entry.key !== row.item.key),
                          { key: row.item.key, name: row.item.name, index, call, at: Date.now() },
                        ]);
                        setMessage(`${row.item.name}: ${loggedText(call.outcome, call.hideUntil, today)}`);
                      }}
                    />
                  ) : null}
                </article>
              </li>
            ),
          )}
        </ol>
      ) : (
        <div className="empty">
          <strong>Nobody to call</strong>
          {emptyText}
          {hiddenHref ? (
            <Link className="td-empty-link" href={hiddenHref}>
              See who is off the list
            </Link>
          ) : null}
        </div>
      )}
    </>
  );
}

/**
 * The buttons on a customer page. Every call logged here keeps its own "Logged. Undo" (newest first), so a
 * wrong first click can still be undone after a second one (the log above is refreshed by the action).
 */
export function CustomerCallForm({
  customerKey,
  customerName,
  today,
  disabledText,
  label,
  message = null,
}: {
  customerKey: string;
  customerName: string;
  today: string;
  disabledText: string | null;
  /** Shown above the buttons when the page offers more than one sales customer ("For Salon X, C2"). */
  label?: string | null;
  /** The message buttons of the salon's Today task, when it is on today's list. */
  message?: MessageLinks | null;
}) {
  const [logged, setLogged] = useState<Array<{ call: LoggedCall; at: number }>>([]);
  const [status, setStatus] = useState('');
  const formRef = useRef<HTMLDivElement>(null);
  return (
    <div className="td-customer-form" ref={formRef} tabIndex={-1} aria-label={label ?? undefined} role={label ? 'group' : undefined}>
      <p className="visually-hidden" role="status" aria-live="polite">{status}</p>
      {label ? <p className="td-form-label">{label}</p> : null}
      {logged.map((entry) => (
        <LoggedNotice
          key={entry.call.id}
          call={entry.call}
          today={today}
          loggedAt={entry.at}
          focusOnMount
          onUndone={() => {
            setLogged((list) => list.filter((other) => other.call.id !== entry.call.id));
            setStatus(`Undone: ${CONTACT_OUTCOME_LABELS[entry.call.outcome]}.`);
            formRef.current?.focus();
          }}
        />
      ))}
      <OutcomeButtons
        customerKey={customerKey}
        customerName={customerName}
        today={today}
        disabledText={disabledText}
        message={message}
        onLogged={(call) => {
          setLogged((list) => [{ call, at: Date.now() }, ...list]);
          setStatus(loggedText(call.outcome, call.hideUntil, today));
        }}
      />
    </div>
  );
}
