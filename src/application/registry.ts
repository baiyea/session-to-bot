export { workerKey } from '../lib/identity.js';
export function indexPorts<T extends { id: string }>(ports: T[]): ReadonlyMap<string, T> {
  const result = new Map<string, T>();
  for (const port of ports) {
    if (!port.id || result.has(port.id)) throw new Error('重复或空的适配器 ID');
    result.set(port.id, port);
  }
  return result;
}
