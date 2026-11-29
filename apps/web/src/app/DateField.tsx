import { useRef, useState } from 'preact/hooks';
import { formatDateWords } from '@taskite/core';
import { Icon, isComposingKey } from '@taskite/ui';
import { Calendar } from './Calendar.tsx';
import { duePreview, parseDueText } from './forms.ts';

/**
 * The task editor's due date in words (PRD §4.4, the "In words" date field): shows "Tomorrow" or "Fri, Jan 15",
 * takes a date typed the way Quick Add reads one ("fri", "next week", "jan 5"; empty for none), and has a
 * calendar behind its button. ↓ or ⌥↓ in the field opens the calendar too, and Esc closes it.
 */
export function DateField({
  value,
  today,
  onCommit,
}: {
  /** The date as `YYYY-MM-DD`, or '' for none. */
  readonly value: string;
  readonly today: string;
  /** A date was typed or picked: `YYYY-MM-DD`, or '' for none. */
  readonly onCommit: (iso: string) => void;
}) {
  /** The text while it's being typed; null shows the date in words. */
  const [text, setText] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  /** Put the keyboard on the calendar's day once it shows. */
  const focusCalendar = useRef(false);
  const shown = value ? formatDateWords(value, today) : '';
  const parsed = text === null ? null : parseDueText(text, today);
  const bad = parsed !== null && !parsed.ok;

  const commit = () => {
    if (text === null || !parsed?.ok) return;
    setText(null);
    if ((parsed.due ?? '') !== value) onCommit(parsed.due ?? '');
  };
  const openCalendar = () => {
    focusCalendar.current = true;
    setOpen(true);
  };
  const pick = (iso: string) => {
    setOpen(false);
    setText(null);
    if (iso !== value) onCommit(iso);
    field.current?.focus();
  };

  return (
    <div class="tk-date-field">
      <div class="tk-date-field-row">
        <input
          ref={field}
          data-field="due"
          class="tk-date-words"
          aria-label="Due date"
          value={text ?? shown}
          placeholder="No date: type tomorrow, fri, jan 5…"
          aria-invalid={bad || undefined}
          aria-describedby="tk-date-field-preview"
          onFocus={(e) => (e.target as HTMLInputElement).select()}
          onInput={(e) => setText((e.target as HTMLInputElement).value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (isComposingKey(e)) return;
            if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
              // Takes the date; the editor stays open, as it does for the system field.
              e.preventDefault();
              commit();
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              openCalendar();
            } else if (e.key === 'Escape' && (text !== null || open)) {
              // Puts back the date shown before typing, and keeps the editor open.
              e.preventDefault();
              e.stopPropagation();
              setText(null);
              setOpen(false);
            }
          }}
        />
        <button
          type="button"
          class="tk-icon-button"
          aria-label={open ? 'Hide calendar' : 'Show calendar'}
          aria-expanded={open}
          title="Calendar"
          onClick={() => (open ? setOpen(false) : openCalendar())}
        >
          <Icon name="calendar" />
        </button>
      </div>
      {text !== null && (
        <p id="tk-date-field-preview" class={bad ? 'tk-error-text' : 'tk-muted'} aria-live="polite">
          {duePreview(text, today)}
        </p>
      )}
      {open && (
        <div
          class="tk-date-field-calendar"
          ref={(el) => {
            if (!el || !focusCalendar.current) return;
            focusCalendar.current = false;
            el.querySelector<HTMLElement>('.tk-calendar-grid [tabindex="0"]')?.focus();
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
            field.current?.focus();
          }}
        >
          <Calendar today={today} selected={parsed?.ok ? parsed.due : value || null} onPick={pick} />
        </div>
      )}
    </div>
  );
}
