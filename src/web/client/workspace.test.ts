import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChannelForm } from './components/channel-form';
import { historyRequest } from './requests';
it('renders arbitrary platform fields and masks secrets', () => {
  const html = renderToStaticMarkup(
    createElement(ChannelForm, {
      fields: [{ key: 'abc', label: 'Private input', required: true, sensitive: true }],
      submit: () => {},
    }),
  );
  expect(html).toContain('Private input');
  expect(html).toContain('type="password"');
});
it('selects history by robot only after unbind or rebind', () => {
  expect(historyRequest('r')).toEqual({ command: 'channel.message.list', data: { robotId: 'r' } });
});
