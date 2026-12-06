import { expect, it } from 'vitest';
import { parseText } from './event.js';

const config = { robotId: 'robot', appKey: 'cli_0123456789abcdef' };
const bot = 'ou_bot';
const sender = { sender_type: 'user', sender_id: { open_id: 'ou_user' } };
const message = {
  create_time: '1700000000000',
  chat_id: 'oc_chat',
  message_id: 'om_original',
  chat_type: 'p2p',
  message_type: 'text',
  content: JSON.stringify({ text: '  你好  ' }),
};
const event = { app_id: config.appKey, sender, message };
const group = {
  ...message,
  chat_type: 'group',
  thread_id: 'omt_topic',
  content: JSON.stringify({ text: '@_user_1  你好 @_user_10' }),
  mentions: [
    { key: '@_user_1', name: '助手', id: { open_id: bot } },
    { key: '@_user_10', name: '助手', id: { open_id: 'ou_other' } },
  ],
};

it('routes human direct messages to the original message without requiring a bot id', () => {
  expect(parseText(config, undefined, event)).toMatchObject({
    chat: { robotId: 'robot', chatId: 'oc_chat' },
    senderId: 'ou_user',
    text: '你好',
    messageId: 'om_original',
    replyTarget: { type: 'direct', id: 'om_original' },
  });
});

it('removes only structured self mentions and preserves thread context', () => {
  expect(parseText(config, bot, { ...event, message: group })).toMatchObject({
    text: '你好 @_user_10',
    replyTarget: { type: 'group', id: 'om_original', inThread: true },
  });
  expect(parseText(config, undefined, { ...event, message: group })).toBeUndefined();
});

it.each([
  { app_id: 'other' },
  { app_id: undefined },
  { sender: { ...sender, sender_type: 'app' } },
  { sender: { ...sender, sender_id: { open_id: bot } } },
  { sender: { ...sender, sender_id: {} } },
  ...[
    { message_type: 'post' },
    { chat_type: 'unknown' },
    { message_id: '../bad' },
    { chat_id: '' },
    { content: 'invalid' },
    { content: 'null' },
    { content: '{"text":" "}' },
  ].map(fields => ({ message: { ...message, ...fields } })),
  ...[
    { mentions: [] },
    { mentions: [{ key: '@_all', name: '所有人', id: { open_id: bot } }] },
    { mentions: group.mentions.slice(1) },
    { content: '{"text":"@_user_10"}' },
    { content: '{"text":"@_user_1 "}' },
  ].map(fields => ({ message: { ...group, ...fields } })),
])('ignores unsupported or incorrectly addressed events %#', fields => {
  expect(parseText(config, bot, { ...event, ...fields })).toBeUndefined();
});
