import { useId, useRef } from 'react';
import { Button, Field, FieldLabel, Input } from './ui/new-york';

export function ChannelPin({ submit, busy }: { submit: (pin: string) => void; busy: boolean }) {
  const id = useId();
  const code = useRef<HTMLInputElement>(null);
  return (
    <form
      autoComplete="off"
      onSubmit={e => {
        e.preventDefault();
        if (busy) return;
        const form = e.currentTarget;
        submit(String(new FormData(form).get('code')));
        form.reset();
        code.current?.focus();
      }}
    >
      <Field className="gap-1.5">
        <FieldLabel htmlFor={id}>验证码</FieldLabel>
        <div className="flex items-center gap-2">
          <Input
            id={id}
            ref={code}
            name="code"
            autoFocus
            type="password"
            autoComplete="off"
            inputMode="numeric"
            required
            pattern="[0-9]{1,12}"
            maxLength={12}
            readOnly={busy}
          />
          <Button aria-busy={busy} aria-disabled={busy}>
            {busy ? '验证中' : '验证'}
          </Button>
        </div>
      </Field>
    </form>
  );
}
