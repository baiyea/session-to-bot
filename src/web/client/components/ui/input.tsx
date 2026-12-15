import type { ComponentProps } from 'react';
export function Input(props: ComponentProps<'input'>) {
  return (
    <input
      data-slot="input"
      className="w-full min-w-0 rounded-lg border bg-transparent disabled:opacity-60"
      {...props}
    />
  );
}
