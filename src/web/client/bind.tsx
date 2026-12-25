import { useLayoutEffect, useRef, useState } from 'react';
import { Check, Link2, Plus } from 'lucide-react';
import type { Data } from '../../core/commands';
import { Logo } from './controls';
import {
  Button,
  Spinner,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  RadioGroup,
  RadioGroupItem,
  Alert,
  AlertDescription,
} from './components/ui/new-york';

type CreateProps = {
  channels: Data<'channel.list'>;
  open: (id: string) => void;
  disabled?: boolean;
  compact?: boolean;
};
export function CreateButtons({ channels, open, disabled, compact }: CreateProps) {
  return channels.map(c => (
    <Button
      key={c.id}
      variant={compact ? 'ghost' : 'outline'}
      disabled={disabled}
      onClick={() => open(c.id)}
    >
      {compact ? <Plus /> : <Logo id={c.id} className="size-4" />}创建{c.name}机器人
    </Button>
  ));
}
type Props = CreateProps & {
  session: Data<'agents.session.show'>;
  executionHint?: string;
  robots: Data<'channel.robot.list'>;
  peers: Map<string, string>;
  chosen?: string;
  error?: string;
  conflict?: string;
  close: () => void;
  refresh: () => Promise<void>;
  bind: (id: string) => Promise<void>;
};
export function BindDialog({
  session,
  executionHint,
  robots,
  channels,
  peers,
  close,
  open,
  refresh,
  bind,
  chosen,
  conflict,
  error: initialError,
}: Props) {
  const [selected, select] = useState(chosen ?? '');
  const [busy, wait] = useState(false);
  const [failure, fail] = useState(initialError ?? '');
  const choices = useRef<HTMLDivElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const reselect = useRef(false);
  const available = (id: string) =>
    !peers.has(id) && channels.some(c => c.id === robots.find(r => r.id === id)?.channelId);
  const error =
    failure ||
    conflict ||
    (selected && !available(selected) ? '所选机器人已被占用或不可用，请刷新列表。' : '');
  const options = robots.toSorted((a, b) => Number(available(b.id)) - Number(available(a.id)));
  const platform = channels.find(c => c.id === robots.find(r => r.id === selected)?.channelId);
  useLayoutEffect(() => {
    choices.current
      ?.querySelector('[aria-checked="true"]')
      ?.closest('label')
      ?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  useLayoutEffect(() => {
    if (busy) return;
    if (error) refreshButton.current?.focus();
    else if (reselect.current) {
      reselect.current = false;
      choices.current?.querySelector<HTMLButtonElement>('[role=radio]:enabled')?.focus();
    }
  }, [error, busy]);
  async function confirm() {
    if (busy) return;
    wait(true);
    try {
      if (error) {
        await refresh();
        reselect.current = true;
        select('');
        fail('');
      } else if (available(selected)) await bind(selected);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={v => {
        if (!v && !busy) close();
      }}
    >
      <DialogContent
        className="modal"
        showCloseButton={!busy}
        onCloseAutoFocus={e => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>绑定机器人</DialogTitle>
          <DialogDescription>选择空闲机器人，绑定到「{session.name}」。</DialogDescription>
        </DialogHeader>
        <div className="modal-body">
          <p aria-live="polite">
            {platform?.bindingHint ?? '选择机器人后，请核对使用范围与本机执行权限。'}
          </p>
          {executionHint && <p>{executionHint}</p>}
          <p className="muted">
            {session.cwd} · {session.id}
          </p>
          <RadioGroup
            ref={choices}
            disabled={busy || !!error}
            value={selected}
            onValueChange={select}
            className="max-h-80 overflow-auto gap-2 py-1"
            aria-label="机器人"
          >
            {options.map(r => (
              <label key={r.id} className="choice">
                <RadioGroupItem
                  value={r.id}
                  disabled={!available(r.id)}
                  onFocus={e =>
                    e.currentTarget.closest('label')?.scrollIntoView({ block: 'nearest' })
                  }
                />
                <span>
                  {r.name}
                  {robots.some(x => x !== r && x.name === r.name) && <small> · {r.id}</small>}
                  <small className="block">
                    {channels.find(c => c.id === r.channelId)?.name ?? r.channelId} ·{' '}
                    {peers.has(r.id)
                      ? '已绑定 / ' + peers.get(r.id)
                      : available(r.id)
                        ? '未绑定'
                        : '渠道未启用'}
                  </small>
                </span>
                {peers.has(r.id) ? (
                  <Link2 className="ml-auto size-4" />
                ) : (
                  selected === r.id && <Check className="ml-auto size-4" />
                )}
              </label>
            ))}
          </RadioGroup>
          {!options.some(r => available(r.id)) && <p className="muted">暂无空闲机器人</p>}
          <div className="flex flex-wrap">
            <CreateButtons compact channels={channels} open={open} disabled={busy || !!error} />
          </div>
        </div>
        <div className="grid gap-3">
          {error && (
            <Alert variant="destructive" data-tone="error">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={close}>
              取消
            </Button>
            <Button
              ref={refreshButton}
              disabled={busy || (!error && !available(selected))}
              onClick={confirm}
            >
              {busy ? <Spinner /> : error ? '刷新列表' : '确认绑定'}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
