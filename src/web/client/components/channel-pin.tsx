import { Input } from './ui/input';
import { Button } from './ui/button';
export function ChannelPin({ submit, busy }: { submit: (pin: string) => void; busy: boolean }) {
  return (
    <form
      onSubmit={e => {
        e.preventDefault();
        const form = e.currentTarget;
        submit(String(new FormData(form).get('code')));
        form.reset();
      }}
    >
      <label>
        验证码
        <Input name="code" type="password" autoComplete="off" required inputMode="numeric" />
      </label>
      <div className="actions">
        <Button disabled={busy}>验证</Button>
      </div>
    </form>
  );
}
