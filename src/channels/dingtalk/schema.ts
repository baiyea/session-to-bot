import { z } from 'zod';
export const schema = z.strictObject({
  appKey: z.string().trim().min(1).describe('App Key'),
  appSecret: z.string().trim().min(1).describe('App Secret'),
  name: z.string().trim().min(1).optional().describe('名称'),
});
export const fields = Object.entries(schema.shape).map(([key, value]) => ({
  key,
  label: value.description!,
  required: !value.isOptional(),
  sensitive: key === 'appSecret',
  type: key === 'appSecret' ? ('password' as const) : ('text' as const),
}));
