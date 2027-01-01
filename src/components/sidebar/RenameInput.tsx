import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { trim } from 'lodash-es';
import { useTranslation } from 'react-i18next';

export default function RenameInput({
  initial,
  onSave,
  onCancel,
}: {
  initial: string;
  onSave: (title: string, keyboard: boolean) => void;
  onCancel: (keyboard: boolean) => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const save = (keyboard = false) => {
    if (done.current) return;
    done.current = true;
    if (trim(value)) onSave(trim(value), keyboard);
    else onCancel(keyboard);
  };

  const cancel = () => {
    if (done.current) return;
    done.current = true;
    onCancel(true);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      save(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
    }
  };

  return (
    <input
      ref={ref}
      dir="auto"
      value={value}
      aria-label={t('sidebar.chatTitle')}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => save()}
      onClick={(event) => event.stopPropagation()}
      className="min-w-0 flex-1 rounded-md border border-accent-purple/60 bg-black/30 px-1.5 py-0.5 text-sm text-text-primary outline-none"
    />
  );
}
