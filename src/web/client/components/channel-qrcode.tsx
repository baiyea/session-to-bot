import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
export function ChannelQRCode({ url }: { url: string }) {
  const [src, set] = useState('');
  useEffect(() => {
    let active = true;
    QRCode.toDataURL(url, { width: 240 })
      .then(value => {
        if (active) set(value);
      })
      .catch(() => {
        if (active) set('error');
      });
    return () => {
      active = false;
    };
  }, [url]);
  return src === 'error' ? (
    <p role="alert">二维码生成失败，请重试</p>
  ) : src ? (
    <img className="mx-auto" src={src} alt="请用对应平台扫码授权" />
  ) : (
    <p>正在生成二维码…</p>
  );
}
