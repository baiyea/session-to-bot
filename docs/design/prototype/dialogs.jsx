import { useState, useId, useRef, useEffect, useLayoutEffect } from 'react';
import {
  Button,
  Input,
  Alert,
  AlertDescription,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogFooter,
  DialogDescription,
  Field,
  FieldLabel,
  FieldSet,
  FieldError,
  FieldDescription,
  Checkbox,
  Spinner,
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogCancel,
  AlertDialogAction,
  AlertDialogFooter,
  Accordion,
  AccordionItem,
  AccordionContent,
  AccordionTrigger,
  RadioGroup,
  RadioGroupItem,
} from '../../../src/web/client/components/ui/new-york';
import {
  Plus,
  ExternalLink,
  CircleAlert,
  CircleCheck,
  KeyRound,
  QrCode,
  Clock3,
  Link2,
  Check,
} from 'lucide-react';
import { ChannelQRCode } from '../../../src/web/client/components/channel-qrcode';
import { channels, demoKey, titleOf, permission, feishuSetup, logos, sessions } from './data';

function Modal({ title, description, channel, children, footer, feedback, busy, close }) {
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
        onOpenAutoFocus={e => {
          const el = e.currentTarget.querySelector('[data-initial-focus]');
          if (el) {
            e.preventDefault();
            el.focus();
          }
        }}
        onEscapeKeyDown={e => {
          if (busy) e.preventDefault();
        }}
        onPointerDownOutside={e => {
          if (busy) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="pr-6 flex items-center gap-2.5">
            {channel && <img className="size-6" src={logos[channel]} alt="" />}
            {title}
          </DialogTitle>
          <DialogDescription className="sr-only">{description}</DialogDescription>
        </DialogHeader>
        <div className="modal-body">{children}</div>
        <div className="grid gap-3">
          {feedback}
          <DialogFooter>{footer}</DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
function Cancel({ close, busy }) {
  return (
    <Button type="button" variant="outline" disabled={busy} data-initial-focus onClick={close}>
      取消
    </Button>
  );
}
export function Unbind({ close, robot, session, confirm }) {
  return (
    <AlertDialog
      open
      onOpenChange={v => {
        if (!v) close();
      }}
    >
      <AlertDialogContent className="modal">
        <AlertDialogTitle>解除绑定？</AlertDialogTitle>
        <div className="modal-body">
          <AlertDialogDescription>
            「{robot.name}」将停止向 Codex 会话「{titleOf(session)}
            」转发消息。机器人和会话都会保留。
          </AlertDialogDescription>
          <code className="muted">{session.sessionId}</code>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={confirm}>
            确认解绑
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
export function CreateButtons({ pending, open, disabled, compact }) {
  return (
    <>
      {Object.keys(channels)
        .filter(c => !pending || pending.channel === c)
        .map(c => (
          <Button
            key={c}
            variant={compact ? 'ghost' : 'outline'}
            disabled={disabled}
            onClick={() => open(c)}
          >
            {compact ? <Plus /> : <img className="size-4" alt="" src={logos[c]} />}
            {pending ? '继续' + channels[c] + '授权' : '创建' + channels[c] + '机器人'}
          </Button>
        ))}
      {pending && (
        <small className="basis-full">
          已有{channels[pending.channel]}授权申请。更换渠道前请先取消或放弃本次授权。
        </small>
      )}
    </>
  );
}

export function Bind({ robots, session, close, open, pending, save }) {
  const [chosen, choose] = useState(null);
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const [conflict, simulateConflict] = useState(false);
  const options = robots.toSorted((a, b) => Number(!!a.sessionId) - Number(!!b.sessionId));
  const refreshButton = useRef(null);
  const choices = useRef(null);
  const reselect = useRef(false);
  useLayoutEffect(() => {
    if (error) refreshButton.current?.focus();
    if (!error && reselect.current) {
      reselect.current = false;
      choices.current?.querySelector('[role=radio]:enabled')?.focus();
    }
  }, [error]);
  async function confirm() {
    if (busy || !chosen || error) return;
    wait(true);
    await new Promise(resolve => setTimeout(resolve, 1500));
    if (conflict || chosen.sessionId || robots.some(x => x.sessionId === session.sessionId)) {
      wait(false);
      choose(null);
      simulateConflict(false);
      fail('绑定未完成。机器人或会话刚刚被占用，请刷新后重新选择。');
      return;
    }
    if (pending) {
      wait(false);
      fail('该会话正在扫码接入，请先取消扫码或完成保存');
    } else save(chosen);
  }
  return (
    <Modal
      title="绑定机器人"
      description={'选择空闲机器人，绑定到「' + titleOf(session) + '」。'}
      busy={busy}
      feedback={
        error && (
          <Alert variant="destructive" data-tone="error">
            <CircleAlert />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )
      }
      close={close}
      footer={
        <>
          <Cancel close={close} busy={busy} />
          {error && !pending ? (
            <Button
              ref={refreshButton}
              onClick={() => {
                reselect.current = true;
                fail('');
              }}
            >
              刷新列表
            </Button>
          ) : (
            <Button
              disabled={(!chosen && !busy) || !!error}
              aria-disabled={busy}
              aria-busy={busy}
              onClick={confirm}
            >
              {busy ? (
                <>
                  <Spinner aria-hidden="true" />
                  正在绑定…
                </>
              ) : (
                '确认绑定'
              )}
            </Button>
          )}
        </>
      }
    >
      <p>
        <strong>{titleOf(session)}</strong>
      </p>
      <p>{permission(chosen?.channel)}</p>
      <p className="muted">
        {session.cwd} · {session.sessionId}
      </p>
      <RadioGroup
        ref={choices}
        disabled={busy || !!error}
        value={chosen?.id ?? ''}
        onValueChange={id => choose(robots.find(r => r.id === id))}
        className="max-h-80 overflow-auto gap-2 py-1"
        aria-label="机器人"
      >
        {options.map(robot => (
          <label key={robot.id} className="choice">
            <RadioGroupItem value={robot.id} disabled={!!robot.sessionId} />
            <span>
              {robot.name}
              {robots.some(x => x !== robot && x.name === robot.name) && (
                <small> · {robot.id}</small>
              )}
              <small className="block">
                {channels[robot.channel]} ·{' '}
                {robot.sessionId
                  ? '已绑定 / ' +
                    (sessions.find(x => x.sessionId === robot.sessionId)?.title || robot.sessionId)
                  : '未绑定'}
              </small>
            </span>
            {robot.sessionId ? (
              <Link2 className="ml-auto size-4" />
            ) : (
              chosen === robot && <Check className="ml-auto size-4" />
            )}
          </label>
        ))}
      </RadioGroup>
      {!robots.some(x => !x.sessionId) && <p className="muted">暂无空闲机器人</p>}
      <div className="flex flex-wrap">
        <CreateButtons compact pending={pending} open={open} disabled={busy} />
      </div>
      {chosen && !busy && !pending && (
        <Field orientation="horizontal" className="gap-2">
          <Checkbox id="simulate-conflict" checked={conflict} onCheckedChange={simulateConflict} />
          <FieldLabel htmlFor="simulate-conflict" className="muted">
            模拟绑定冲突
          </FieldLabel>
        </Field>
      )}
    </Modal>
  );
}

function useCredentials({ edit, channel, session, appId, close, save }) {
  const id = useId();
  const [name, rename] = useState(edit?.name ?? '');
  const [key, setKey] = useState(edit ? '' : appId);
  const [secret, setSecret] = useState(edit ? '' : 'preview');
  const [simulate, setSimulate] = useState(false);
  const [phase, setPhase] = useState('idle');
  const checking = phase === 'checking';
  const bad = phase === 'failed';
  const tested = phase === 'passed';
  const keyInput = useRef(null);
  const saveButton = useRef(null);
  const testButton = useRef(null);
  const [rejection, reject] = useState(null);
  const blocked = rejection && rejection.key === key.trim();
  const invalidKey = bad || !!blocked;
  const canTest = !blocked && !!name.trim() && !!key.trim() && !!secret.trim();
  const canSave = tested && !blocked;
  useEffect(() => {
    if (!checking) return;
    const timer = setTimeout(() => setPhase(simulate ? 'failed' : 'passed'), 550);
    return () => clearTimeout(timer);
  }, [checking, simulate]);
  useLayoutEffect(() => {
    // Don't move focus away if the user already left the test button.
    if (blocked || (bad && document.activeElement === testButton.current)) {
      keyInput.current?.focus();
      keyInput.current?.closest('fieldset')?.scrollIntoView({ block: 'nearest' });
    } else if (tested && document.activeElement === testButton.current) saveButton.current?.focus();
  }, [phase, blocked]);
  const label = channel === 'feishu' ? 'App ID' : 'App Key';
  function update(setValue, value) {
    setValue(value);
    setPhase('idle');
  }
  const fields = (
    <form
      id={id}
      autoComplete="off"
      onSubmit={event => {
        event.preventDefault();
        if (!canSave) return;
        const reason = save(name.trim(), key.trim(), edit);
        if (reason) {
          reject({ key: key.trim(), reason });
          setPhase('idle');
        }
      }}
    >
      <div>
        <p>
          {edit
            ? '请重新填写应用凭据，并测试连接。'
            : channel === 'feishu'
              ? '请填写飞书自建应用的凭据。'
              : '请先在钉钉开放平台启用机器人与 Stream 模式。'}
        </p>
        <FieldDescription className="text-xs mt-1">
          仅模拟连接测试。请勿填写真实密钥。
          {edit && '本次演示的 ' + label + ' 与详情中的 AppID 相同。'}
        </FieldDescription>
      </div>
      <FieldSet disabled={checking} className="gap-4">
        <Field className="gap-1.5">
          <FieldLabel htmlFor={id + '-name'}>机器人名称</FieldLabel>
          <Input
            id={id + '-name'}
            value={name}
            onChange={e => update(rename, e.target.value)}
            maxLength={80}
            required
            data-initial-focus={edit ? '' : undefined}
          />
        </Field>
        <Field data-invalid={invalidKey} className="gap-1.5">
          <FieldLabel htmlFor={id + '-key'}>{label}</FieldLabel>
          <Input
            ref={keyInput}
            id={id + '-key'}
            value={key}
            onChange={e => update(setKey, e.target.value)}
            aria-invalid={invalidKey}
            aria-describedby={invalidKey ? id + '-error' : undefined}
            required
          />
        </Field>
        <Field data-invalid={bad} className="gap-1.5">
          <FieldLabel htmlFor={id + '-secret'}>App Secret</FieldLabel>
          <Input
            id={id + '-secret'}
            type="password"
            autoComplete="new-password"
            value={secret}
            aria-invalid={bad}
            aria-describedby={bad ? id + '-error' : undefined}
            onChange={e => update(setSecret, e.target.value)}
            required
          />
        </Field>
        <Field orientation="horizontal" className="gap-2">
          <Checkbox
            id={id + '-simulate'}
            checked={simulate}
            disabled={checking}
            onCheckedChange={v => update(setSimulate, v)}
          />
          <FieldLabel className="muted" htmlFor={id + '-simulate'}>
            模拟连接失败
          </FieldLabel>
        </Field>
      </FieldSet>
    </form>
  );
  const feedback = invalidKey ? (
    <FieldError id={id + '-error'} className="flex gap-2 items-center text-[13px]">
      <CircleAlert className="size-4" />
      {blocked ? rejection.reason : '连接测试失败，请核对 ' + label + ' 和 App Secret 后重新测试。'}
    </FieldError>
  ) : tested ? (
    <div role="status" className="flex gap-2 items-center text-success text-[13px]">
      <CircleCheck className="size-4" />
      示例连接测试通过
    </div>
  ) : (
    <small role="status">{checking ? '正在测试连接…' : '保存前请先测试连接。'}</small>
  );
  const footer = (
    <>
      <Cancel close={close} />
      <Button
        type="button"
        variant="outline"
        ref={testButton}
        disabled={!canTest}
        aria-disabled={checking}
        aria-busy={checking}
        onClick={() => {
          if (!checking && canTest) setPhase('checking');
        }}
      >
        {checking ? (
          <>
            <Spinner aria-hidden="true" />
            测试中
          </>
        ) : bad ? (
          '重新测试'
        ) : (
          '测试连接'
        )}
      </Button>
      <Button ref={saveButton} form={id} type="submit" disabled={!canSave}>
        {session ? '保存并绑定' : '保存机器人'}
      </Button>
    </>
  );
  return { fields, footer, feedback };
}

export function Setup({ robots, channel, session, edit, close, pending, defer, discard, submit }) {
  const [step, stepTo] = useState('scan');
  const [mode, setMode] = useState('scan');
  const [error, fail] = useState('');
  const label = channels[channel];
  const existing = robots.find(x => x.appId && x.channel === channel && (!session || !x.sessionId));
  let index = robots.length;
  while (
    robots.some(x => x.appId === demoKey(index)) ||
    Object.values(pending).some(x => x.appId === demoKey(index))
  )
    index++;
  const appId = demoKey(index);
  const receipt = pending[session?.sessionId ?? 'list'];
  function save(name, key, previous) {
    if (previous?.appId && key !== previous.appId)
      return '更换' + label + '应用请添加新的机器人，已有绑定会保留在原机器人。';
    if (robots.some(x => x !== previous && x.channel === channel && x.appId === key))
      return '此' + label + '应用已经添加，请使用已有机器人或更换应用。';
    if (session && (previous?.sessionId || robots.some(x => x.sessionId === session.sessionId)))
      return '会话或机器人已被占用，请重新选择。';
    submit({
      ...previous,
      id: previous?.id ?? 'demo-robot-' + (robots.length + 1),
      name: name || previous?.name || label + '助手 ' + (robots.length + 1),
      appId: key,
      channel,
      sessionId: session?.sessionId ?? previous?.sessionId,
      messages: session ? [] : (previous?.messages ?? []),
      status: previous?.status ?? 'connected',
    });
  }
  function accept(key, previous) {
    const reason = save('', key, previous);
    if (reason) fail(reason);
  }
  const { fields, footer, feedback } = useCredentials({
    edit,
    channel,
    session,
    appId,
    close,
    save,
  });
  if (edit)
    return (
      <Modal
        channel={channel}
        title={'编辑' + label + '机器人'}
        description="修改机器人名称或应用凭据，连接测试通过后可以保存。"
        close={close}
        footer={footer}
        feedback={feedback}
      >
        {fields}
      </Modal>
    );
  const previous = receipt && robots.find(x => x.id === receipt.id);
  return (
    <Modal
      channel={channel}
      description={
        session ? '目标会话为「' + titleOf(session) + '」。' : '创建后可在会话中绑定机器人。'
      }
      feedback={
        error ? <FieldError>{error}</FieldError> : !receipt && mode === 'manual' ? feedback : null
      }
      footer={receipt || mode === 'scan' ? <Cancel close={close} /> : footer}
      title={(receipt ? '确认' : '创建') + label + (receipt ? '授权' : '机器人')}
      close={close}
    >
      {session ? (
        <div className="grid gap-1">
          <strong>
            {receipt ? '待确认绑定到' : '创建后自动绑定到'}「{titleOf(session)}」
          </strong>
          <small>
            {session.cwd} · {session.sessionId}
          </small>
          <small>{permission(channel)}</small>
        </div>
      ) : (
        <p>
          {previous
            ? '更新密钥后，机器人名称和会话绑定保持不变。'
            : '创建后仅保存机器人，可稍后绑定会话。'}
        </p>
      )}
      {channel === 'feishu' && <p className="muted">{feishuSetup}</p>}
      {receipt ? (
        <section className="grid gap-3">
          <p className="warn" role="alert">
            {previous
              ? '已有机器人的密钥发生变化，请确认更新。'
              : session
                ? '项目目录已变更，请重新核对。'
                : '机器人暂未保存，请重试。'}
          </p>
          {previous && <strong>{previous.name}</strong>}
          <small>AppID · {receipt.appId}</small>
          {session && (
            <>
              <small>
                原目录 · {session.cwd}
                {!previous && '-old'}
              </small>
              <strong>目标目录 · {session.cwd}</strong>
            </>
          )}
          <small>离线演示 · 不会更新真实密钥或绑定</small>
          <Button onClick={() => accept(receipt.appId, previous)}>
            {previous
              ? session
                ? '确认更新密钥并绑定'
                : '确认更新密钥'
              : session
                ? '确认绑定到此目录'
                : '重试保存'}
          </Button>
          {session && (
            <Button variant="ghost" onClick={discard}>
              放弃本次授权
            </Button>
          )}
        </section>
      ) : (
        <>
          <Accordion
            type="single"
            value={mode}
            onValueChange={v => {
              if (v) {
                setMode(v);
                fail('');
              }
            }}
          >
            <AccordionItem value="scan">
              <AccordionTrigger className="py-3">
                <span className="flex gap-2">
                  <QrCode className="size-4" />
                  扫码或网页授权
                </span>
              </AccordionTrigger>
              <AccordionContent>
                <section className="authorization" aria-label={label + '授权'}>
                  {step === 'expired' ? (
                    <div className="scan-options">
                      <div className="grid place-items-center size-36 rounded-lg bg-muted">
                        <Clock3 className="size-9" />
                      </div>
                      <div className="scan-instructions">
                        <p role="status">二维码已过期，请重新获取。</p>
                        <Button onClick={() => stepTo('scan')}>获取{label}二维码</Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="scan-options">
                        <ChannelQRCode url={'SessionToBot offline preview: ' + channel} />
                        <div className="scan-instructions">
                          <strong role="status" className="flex gap-2 items-center">
                            <Spinner aria-hidden="true" />
                            {step === 'web'
                              ? '等待网页授权'
                              : step === 'scanned'
                                ? '已扫码，等待手机确认'
                                : '等待扫码'}
                          </strong>
                          <p className="muted text-balance">
                            {step === 'web'
                              ? '网页授权与扫码共用本次申请。'
                              : '请用手机' + label + '扫码确认。完成后，页面会自动更新。'}
                          </p>
                          {step === 'scan' && (
                            <Button onClick={() => stepTo('web')}>
                              打开{label}授权页
                              <ExternalLink />
                            </Button>
                          )}
                          <small>离线演示 · 二维码和授权均为模拟</small>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap justify-center">
                        {step === 'scan' && (
                          <Button variant="outline" size="sm" onClick={() => stepTo('scanned')}>
                            模拟已扫码
                          </Button>
                        )}
                        <Button size="sm" variant="outline" onClick={() => accept(appId)}>
                          {step === 'web' ? '模拟网页授权确认' : '模拟扫码确认'}
                        </Button>
                      </div>
                      <details className="muted">
                        <summary>模拟授权异常</summary>
                        <Button variant="ghost" onClick={() => stepTo('expired')}>
                          模拟二维码过期
                        </Button>
                        <Button variant="ghost" onClick={() => defer({ channel, appId })}>
                          {session ? '模拟目录变更' : '模拟保存失败'}
                        </Button>
                        {existing && (
                          <Button
                            variant="ghost"
                            onClick={() =>
                              defer({ channel, appId: existing.appId, id: existing.id })
                            }
                          >
                            模拟密钥变更 · {existing.name}
                          </Button>
                        )}
                      </details>
                    </>
                  )}
                </section>
              </AccordionContent>
            </AccordionItem>
            <AccordionItem value="manual">
              <AccordionTrigger className="py-3">
                <span className="flex gap-2 items-center">
                  <KeyRound className="size-4" />
                  手动填写 {channel === 'feishu' ? 'App ID' : 'App Key'}
                </span>
              </AccordionTrigger>
              <AccordionContent className="px-1">{fields}</AccordionContent>
            </AccordionItem>
          </Accordion>
        </>
      )}
    </Modal>
  );
}
