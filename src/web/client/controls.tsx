import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  Bot,
  Check,
  Copy,
  CircleCheck,
  CircleAlert,
  Clock3,
  Link2,
  Unlink,
  RefreshCw,
} from 'lucide-react';
import {
  Button,
  Badge,
  Spinner,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from './components/ui/new-york';

export function Hint({
  text,
  children,
  side = 'top',
}: {
  text: ReactNode;
  children: ReactNode;
  side?: 'top' | 'bottom' | 'right';
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side} sideOffset={5} className="max-w-80 wrap-anywhere">
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

export function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success('已复制' + label);
    } catch {
      toast.error('无法写入剪贴板，请选中文字手动复制。');
    }
  }
  return (
    <>
      <code>{value}</code>
      <Hint text={'复制' + label}>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={'复制' + label}
          className="text-muted-foreground"
          onClick={copy}
          onBlur={() => setCopied(false)}
          onMouseLeave={() => setCopied(false)}
        >
          {copied ? <Check className="text-success" /> : <Copy />}
        </Button>
      </Hint>
    </>
  );
}

const states = {
  running: ['success', '桥接运行中'],
  paused: ['neutral', '桥接已停止'],
  connected: ['success', '已连接'],
  idle: ['neutral', '未连接'],
  stopped: ['neutral', '连接已停止'],
  connecting: ['warning', '连接中', Spinner],
  disconnected: ['warning', '正在重连', RefreshCw],
  error: ['error', '连接失败', CircleAlert],
  bound: ['success', '已绑定', Link2],
  unbound: ['neutral', '未绑定', Unlink],
  available: ['success', '可续接', CircleCheck],
  busy: ['warning', '处理中', Clock3],
  unavailable: ['warning', '暂不可用', CircleAlert],
  unknown: ['neutral', '状态未知', CircleAlert],
} as const;

export function Status({
  state,
  prefix = '',
  variant = 'plain',
}: {
  state?: string;
  prefix?: string;
  variant?: 'plain' | 'channel' | 'bridge';
}) {
  const [tone, label, Icon] =
    state && Object.hasOwn(states, state) ? states[state as keyof typeof states] : states.unknown;
  const content = (
    <span className={'status ' + variant} data-tone={tone} data-state={state}>
      {Icon ? (
        <Icon aria-hidden="true" className="size-3.5" />
      ) : (
        <span className="status-dot" aria-hidden="true" />
      )}
      {prefix}
      {label}
    </span>
  );
  return variant === 'channel' ? (
    <Badge variant="outline" className="connection" data-tone={tone} data-state={state}>
      {content}
    </Badge>
  ) : (
    content
  );
}

const logos = import.meta.glob<string>('./assets/*.png', { eager: true, import: 'default' });
export function Logo({ id, className }: { id: string; className?: string }) {
  const src = logos['./assets/' + id + '.png'];
  return src ? (
    <img alt="" className={className} src={src} />
  ) : (
    <Bot aria-hidden="true" className={className} />
  );
}
