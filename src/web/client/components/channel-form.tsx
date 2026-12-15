import type { Data } from '../../../core/commands';
import { Input } from './ui/input';
import { Button } from './ui/button';
export function ChannelForm({
  fields,
  submit,
  busy,
}: {
  fields: Data<'channel.list'>[number]['fields'];
  submit: (data: Record<string, string>) => void;
  busy?: boolean;
}) {
  return (
    <form
      autoComplete="off"
      onSubmit={e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        submit(
          Object.fromEntries(
            fields.map(f => [f.key, String(data.get(f.key) ?? '').trim()]).filter(([, v]) => v),
          ),
        );
      }}
    >
      {fields.map(f => (
        <label key={f.key}>
          {f.label}
          {!f.required && '（可选）'}
          <Input
            name={f.key}
            type={f.sensitive ? 'password' : f.type}
            required={f.required}
            autoComplete="off"
          />
        </label>
      ))}
      <div className="actions">
        <Button disabled={busy}>
          {busy ? '正在验证…' : fields.length ? '验证并保存' : '获取二维码'}
        </Button>
      </div>
    </form>
  );
}
