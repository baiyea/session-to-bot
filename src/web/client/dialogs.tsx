import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, Clock3, ExternalLink, KeyRound, QrCode } from 'lucide-react';
import { toast } from 'sonner';
import type { Data } from '../../core/commands';
import { call } from './requests';
import { Logo } from './controls';
import { ChannelQRCode } from './components/channel-qrcode';
import { ChannelPin } from './components/channel-pin';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldError,
  FieldLabel,
  FieldSet,
  Input,
  Spinner,
} from './components/ui/new-york';

type Robot = Data<'channel.robot.show'>;
type Platform = Data<'channel.list'>[number];
type Auth = Data<'channel.robot.add'>;
type Pending = Extract<Auth, { id: string }>;
type SetupProps = {
  platform: Platform;
  robot?: Robot;
  session?: Data<'agents.session.show'>;
  agentName?: string;
  executionHint?: string;
  close(): void;
  saved(robot: Robot): Promise<void>;
};

export function UnbindDialog({
  robot,
  sessionName,
  sessionId,
  close,
  confirm,
}: {
  robot: Robot;
  sessionName: string;
  sessionId?: string;
  close(): void;
  confirm(): Promise<void>;
}) {
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  return (
    <AlertDialog
      open
      onOpenChange={open => {
        if (!open && !busy) close();
      }}
    >
      <AlertDialogContent className="modal" onCloseAutoFocus={e => e.preventDefault()}>
        <AlertDialogTitle>解除绑定？</AlertDialogTitle>
        <div className="modal-body">
          <AlertDialogDescription>
            「{robot.name}」将停止向会话「{sessionName}」转发消息。机器人、会话和历史记录都会保留。
          </AlertDialogDescription>
          {sessionId && sessionId !== sessionName && <code className="muted">{sessionId}</code>}
        </div>
        <div className="grid gap-3">
          {error && <FieldError>{error}</FieldError>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              aria-busy={busy}
              aria-disabled={busy}
              disabled={!!error}
              onClick={async e => {
                e.preventDefault();
                if (busy) return;
                wait(true);
                try {
                  await confirm();
                } catch (e) {
                  wait(false);
                  fail((e as Error).message + '。请关闭弹窗，重新核对绑定。');
                }
              }}
            >
              {busy ? '正在解绑…' : '确认解绑'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function setupRequest(platform: Platform, robot?: Robot, input?: Record<string, string>) {
  return robot
    ? call({
        command: 'channel.robot.update',
        data: { platform: platform.id, robotId: robot.id, input },
      })
    : call({ command: 'channel.robot.add', data: { platform: platform.id, input } });
}

function webLink(platform: Platform, pending?: Pending) {
  if (!platform.webAuth || !pending || !URL.canParse(pending.url)) return;
  const link = new URL(pending.url);
  if (link.protocol === 'https:' && !link.username && !link.password) return link.href;
}

function discardTicket(id: string) {
  void call({ command: 'auth.cancel', data: { id } }).catch(() => {});
}

function ScanPanel({
  platform,
  pending,
  error,
  busy,
  confirmed,
  request,
  pin,
}: {
  platform: Platform;
  pending?: Pending;
  error: string;
  busy: boolean;
  confirmed: boolean;
  request(): void;
  pin(value: string): void;
}) {
  const [opened, setOpened] = useState('');
  const url = webLink(platform, pending);
  return (
    <section className="authorization" aria-label={platform.name + '授权'}>
      <div className="scan-options">
        {pending ? (
          <ChannelQRCode key={pending.id} url={pending.url} />
        ) : (
          <div className="grid place-items-center size-36 rounded-lg bg-muted text-muted-foreground">
            {busy ? (
              <Spinner className="size-8" />
            ) : error ? (
              <Clock3 className="size-9" />
            ) : (
              <QrCode className="size-9" />
            )}
          </div>
        )}
        <div className="scan-instructions">
          {!pending ? (
            <>
              <p className="muted">请用手机{platform.name}扫码，核对账户与授权范围。</p>
              <Button disabled={!confirmed || busy} onClick={request}>
                {busy ? '正在获取…' : '获取二维码'}
              </Button>
            </>
          ) : pending.state === 'pin_required' ? (
            <>
              <strong role="status">已扫码，请输入手机上的验证码</strong>
              <ChannelPin busy={busy} submit={pin} />
            </>
          ) : (
            <>
              <strong role="status" className="flex gap-2 items-center">
                <Spinner aria-hidden />
                {opened === pending.id ? '等待网页授权' : '等待扫码'}
              </strong>
              <p className="muted">请用手机{platform.name}扫码确认。授权成功后自动保存。</p>
              {url && (
                <Button asChild>
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setOpened(pending.id)}
                  >
                    打开{platform.name}授权页 <ExternalLink />
                  </a>
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

export function SetupDialog({
  platform,
  robot,
  session,
  agentName,
  executionHint,
  close,
  saved,
}: SetupProps) {
  const id = useId();
  const [confirmed, accept] = useState(!session);
  const [manual, setManual] = useState(platform.setup === 'manual');
  const [pending, setPending] = useState<Pending>();
  const [error, fail] = useState('');
  const [action, setAction] = useState<
    'test' | 'save' | 'scan' | 'poll' | 'pin' | 'cancel' | 'bind'
  >();
  const [values, setValues] = useState<Record<string, string>>(robot ? { name: robot.name } : {});
  const [validation, setValidation] = useState<'idle' | 'passed' | 'failed'>('idle');
  const [rejected, reject] = useState<{ key: string; reason: string }>();
  const [saveFailed, setSaveFailed] = useState(false);
  const [locked, lock] = useState(false);
  const closed = useRef(false);
  const testButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const checkbox = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const keyInput = useRef<HTMLInputElement>(null);
  const busy = !!action;
  const testing = action === 'test';
  const saving = action === 'save' || action === 'bind';
  const canClose = !busy || action === 'scan' || testing;
  const fields = platform.fields;
  const identity = fields.find(f => f.required && !f.sensitive && f.key !== 'name') ?? fields[0];
  const input = Object.fromEntries(
    fields.map(f => [f.key, values[f.key]?.trim() ?? '']).filter(([, value]) => value),
  );
  const blocked =
    rejected && identity && input[identity.key] === rejected.key ? rejected.reason : '';
  const canTest = !blocked && fields.every(f => !f.required || input[f.key]) && !locked;
  const canSave = canTest && validation === 'passed' && confirmed;
  const feedback = manual && blocked ? blocked : error;

  useLayoutEffect(() => {
    if (
      document.activeElement !== testButton.current &&
      document.activeElement !== saveButton.current &&
      !(blocked && document.activeElement === document.body)
    )
      return;
    if (blocked || validation === 'failed') {
      keyInput.current?.focus();
      keyInput.current?.scrollIntoView({ block: 'nearest' });
    } else if (validation === 'passed' && !error) {
      (confirmed ? saveButton : checkbox).current?.focus();
    }
  }, [validation, blocked, confirmed, error]);

  function rejectApplication(code?: string) {
    if (code !== 'duplicate' && code !== 'account_changed') return false;
    const reason =
      code === 'duplicate'
        ? '此' + platform.name + '应用已经添加，请使用已有机器人或更换应用。'
        : '更新必须使用原账户。请核对应用标识，或另行创建机器人。';
    if (manual && identity) {
      reject({ key: input[identity.key], reason });
      setValidation('idle');
    } else fail(reason);
    return true;
  }

  async function test() {
    if (!canTest || busy) return;
    setAction('test');
    fail('');
    setValidation('idle');
    try {
      await call({
        command: 'channel.robot.validate',
        data: { platform: platform.id, robotId: robot?.id, input },
      });
      setValidation('passed');
    } catch (e) {
      const error = e as Error & { code?: string };
      if (!rejectApplication(error.code)) {
        fail('连接测试失败，请核对凭据。' + error.message);
        setValidation('failed');
      }
    } finally {
      setAction(undefined);
    }
  }

  async function perform(kind: 'scan' | 'save' | 'poll' | 'pin', request: () => Promise<Auth>) {
    if (busy || !confirmed || locked) return;
    setAction(kind);
    fail('');
    try {
      const result = await request();
      // The operator may dismiss the dialog before the platform issues its QR ticket.
      if (closed.current) {
        if ('id' in result) discardTicket(result.id);
        return;
      }
      if ('id' in result) {
        setPending(result);
        return;
      }
      setPending(undefined);
      setSaveFailed(false);
      if (result.state !== 'success') {
        fail(result.message);
        return;
      }
      // The robot is already persisted. A later bind failure must never repeat creation.
      lock(true);
      setAction('bind');
      try {
        await saved(result.robot);
      } catch (e) {
        fail('机器人已保存。' + (e as Error).message);
      }
    } catch (e) {
      const error = e as Error & { code?: string };
      setSaveFailed(false);
      if (pending && error.code === 'config_write_failed') {
        setSaveFailed(true);
        fail(error.message);
      } else if (rejectApplication(error.code)) {
        setPending(undefined);
      } else if (error.code === 'expired') {
        setPending(undefined);
        fail('二维码已过期，请重新获取。');
      } else if (
        kind !== 'scan' &&
        ((error.code === 'control_failed' && error.message.includes('连接中断')) ||
          error.code === 'network_error' ||
          e instanceof TypeError)
      ) {
        setPending(undefined);
        lock(true);
        fail('操作结果尚未确认，请关闭弹窗并刷新机器人列表后核对，避免重复提交。');
      } else {
        if (kind === 'poll' && pending) discardTicket(pending.id);
        if (kind === 'poll' || error.code === 'config_write_failed') setPending(undefined);
        fail(error.message);
      }
    } finally {
      setAction(undefined);
    }
  }

  function requestCode() {
    void perform('scan', () => setupRequest(platform, robot));
  }

  useEffect(() => {
    if (manual || session) return;
    const timer = setTimeout(requestCode, 0);
    return () => clearTimeout(timer);
  }, [manual, session]);

  useEffect(() => {
    if (!pending || busy || locked) return;
    const remaining = pending.expiresAt - Date.now();
    const timer = setTimeout(
      () => {
        if (pending.expiresAt <= Date.now()) {
          setSaveFailed(false);
          discardTicket(pending.id);
          setPending(undefined);
          fail('二维码已过期，请重新获取。');
        } else if (pending.state === 'waiting' && !saveFailed) {
          void perform('poll', () => call({ command: 'auth.status', data: { id: pending.id } }));
        }
      },
      Math.max(
        0,
        pending.state === 'waiting' && !saveFailed ? Math.min(1100, remaining) : remaining,
      ),
    );
    return () => clearTimeout(timer);
  }, [pending, busy, locked, saveFailed]);

  async function leave(switchMode = false) {
    if (!canClose || (switchMode && busy)) return;
    if (pending) {
      setAction('cancel');
      try {
        await call({ command: 'auth.cancel', data: { id: pending.id } });
        setPending(undefined);
        setSaveFailed(false);
        if (!switchMode) toast('已取消' + platform.name + '授权申请');
      } catch (e) {
        setPending(undefined);
        fail('取消结果尚未确认。' + (e as Error).message);
        lock(true);
        return;
      } finally {
        setAction(undefined);
      }
    }
    if (!switchMode) {
      closed.current = true;
      return close();
    }
    fail('');
    setValidation('idle');
    setManual(!manual);
  }

  const credentials = (
    <form
      id={id}
      autoComplete="off"
      onSubmit={e => {
        e.preventDefault();
        if (canSave) void perform('save', () => setupRequest(platform, robot, input));
      }}
    >
      <FieldSet disabled={busy || locked} className="gap-4">
        {fields.map(field => {
          const invalid =
            (field === identity && !!blocked) ||
            (validation === 'failed' && (field.required || field.sensitive));
          const name = id + '-' + field.key;
          return (
            <Field key={field.key} data-invalid={invalid} className="gap-1.5">
              <div className="flex gap-1.5 items-center">
                <FieldLabel htmlFor={name}>{field.label}</FieldLabel>
                {!field.required && <small>可选</small>}
              </div>
              <Input
                ref={field === identity ? keyInput : undefined}
                id={name}
                name={field.key}
                value={values[field.key] ?? ''}
                autoComplete={field.sensitive ? 'new-password' : 'off'}
                type={field.sensitive ? 'password' : field.type}
                required={field.required}
                aria-invalid={invalid}
                aria-describedby={invalid ? id + '-error' : undefined}
                onChange={e => {
                  setValues({ ...values, [field.key]: e.target.value });
                  setValidation('idle');
                  fail('');
                }}
              />
            </Field>
          );
        })}
      </FieldSet>
    </form>
  );

  const scan =
    saveFailed && pending ? (
      <p role="status">授权已确认。可在本次授权到期前重试保存，无需再次扫码。</p>
    ) : (
      !locked && (
        <ScanPanel
          platform={platform}
          pending={pending}
          error={error}
          busy={busy}
          confirmed={confirmed}
          request={requestCode}
          pin={pin => {
            if (pending)
              void perform('pin', () =>
                call({ command: 'auth.pin', data: { id: pending.id, pin } }),
              );
          }}
        />
      )
    );
  const title = (robot ? '编辑' : '创建') + platform.name + '机器人';
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) void leave();
      }}
    >
      <DialogContent
        className="modal"
        showCloseButton={!saving}
        onOpenAutoFocus={e => {
          if (!manual && !session) {
            e.preventDefault();
            cancelButton.current?.focus();
          }
        }}
        onCloseAutoFocus={e => e.preventDefault()}
        onEscapeKeyDown={e => {
          if (!canClose) e.preventDefault();
        }}
        onPointerDownOutside={e => {
          if (!canClose) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="pr-6 flex items-center gap-2.5">
            <Logo id={platform.id} className="size-6" />
            {title}
          </DialogTitle>
          <DialogDescription className="sr-only">
            凭据仅保存在本机。{session ? '请核对会话和共享权限。' : '保存后可在会话中管理绑定。'}
          </DialogDescription>
        </DialogHeader>
        <div className="modal-body">
          {session ? (
            <div className="grid gap-2">
              <strong>
                创建后自动绑定到{agentName && ' ' + agentName}「{session.name || session.id}」
              </strong>
              <small>
                {session.cwd || '目录未提供'} · {session.id}
              </small>
              {platform.bindingHint && <p>{platform.bindingHint}</p>}
              {executionHint && <p>{executionHint}</p>}
              <Field orientation="horizontal" className="gap-2">
                <Checkbox
                  ref={checkbox}
                  id={id + '-permission'}
                  checked={confirmed}
                  disabled={busy || !!pending || locked}
                  onCheckedChange={v => accept(v === true)}
                />
                <FieldLabel htmlFor={id + '-permission'}>我已核对会话目录和使用权限</FieldLabel>
              </Field>
            </div>
          ) : robot ? (
            <p>请用原账户重新{manual ? '填写凭据并测试连接' : '授权'}，已有绑定将保留。</p>
          ) : (
            <p>凭据仅保存在本机。创建后仅保存机器人，可稍后绑定会话。</p>
          )}
          {platform.setup === 'qr' && fields.length ? (
            <Accordion
              type="single"
              value={manual ? 'manual' : 'scan'}
              disabled={(busy && action !== 'poll') || locked}
              onValueChange={v => {
                if (v) void leave(true);
              }}
            >
              <AccordionItem value="scan">
                <AccordionTrigger>
                  <span className="flex gap-2 items-center">
                    <QrCode className="size-4" />
                    {platform.webAuth ? '扫码或网页授权' : '扫码授权'}
                  </span>
                </AccordionTrigger>
                <AccordionContent>{!manual && scan}</AccordionContent>
              </AccordionItem>
              <AccordionItem value="manual">
                <AccordionTrigger>
                  <span className="flex gap-2 items-center">
                    <KeyRound className="size-4" />
                    手动填写 {identity.label}
                  </span>
                </AccordionTrigger>
                <AccordionContent>{manual && credentials}</AccordionContent>
              </AccordionItem>
            </Accordion>
          ) : manual ? (
            credentials
          ) : (
            scan
          )}
        </div>
        <div className="grid gap-3">
          {feedback ? (
            <FieldError id={id + '-error'} className="flex gap-2 items-center text-[13px]">
              <CircleAlert className="size-4" /> {feedback}
            </FieldError>
          ) : saving ? (
            <small role="status">{action === 'bind' && session ? '正在绑定…' : '正在保存…'}</small>
          ) : (
            manual &&
            (validation === 'passed' ? (
              <div role="status" className="flex gap-2 items-center text-success text-[13px]">
                <CircleCheck className="size-4" /> 连接测试通过
              </div>
            ) : (
              <small role="status">{testing ? '正在测试连接…' : '保存前请先测试连接。'}</small>
            ))
          )}
          <DialogFooter>
            <Button
              ref={cancelButton}
              variant="outline"
              aria-disabled={!canClose}
              onClick={() => void leave()}
            >
              {locked ? '关闭' : pending ? '取消授权' : '取消'}
            </Button>
            {saveFailed && pending && (
              <Button
                disabled={busy}
                onClick={() =>
                  void perform('poll', () =>
                    call({ command: 'auth.status', data: { id: pending.id } }),
                  )
                }
              >
                重试保存
              </Button>
            )}
            {manual && (
              <>
                <Button
                  variant="outline"
                  ref={testButton}
                  disabled={!canTest || saving}
                  aria-disabled={testing}
                  aria-busy={testing}
                  onClick={test}
                >
                  {testing ? (
                    <>
                      <Spinner aria-hidden />
                      测试中
                    </>
                  ) : validation === 'failed' ? (
                    '重新测试'
                  ) : (
                    '测试连接'
                  )}
                </Button>
                <Button
                  ref={saveButton}
                  form={id}
                  type="submit"
                  disabled={!canSave}
                  aria-busy={saving}
                  aria-disabled={saving}
                >
                  {saving ? '正在保存…' : session ? '保存并绑定' : '保存机器人'}
                </Button>
              </>
            )}
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
