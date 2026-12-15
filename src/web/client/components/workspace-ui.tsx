import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Icon } from './icons';
export function Modal({
  title,
  close,
  busy,
  children,
}: {
  title: string;
  close(): void;
  busy?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus();
    return () => {
      dialog.close();
      if (document.activeElement === document.body) {
        document.querySelector<HTMLElement>('.agents [aria-current=true]')?.focus();
      }
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={event => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <header className="spread">
        <h2>{title}</h2>
        <button
          type="button"
          className="icon text-button"
          aria-label="关闭"
          disabled={busy}
          onClick={close}
        >
          <Icon name="x" />
        </button>
      </header>
      {children}
    </dialog>
  );
}

export function Search({
  label,
  value,
  change,
}: {
  label: string;
  value: string;
  change(value: string): void;
}) {
  return (
    <label className="filter">
      <Icon name="search" />
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={event => change(event.target.value)}
      />
    </label>
  );
}
