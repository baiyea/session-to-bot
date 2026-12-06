import type { SessionKey } from '../core/models.js';
export const ROBOT_MESSAGE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const workerKey = (key: SessionKey) => JSON.stringify([key.agent, key.sessionId]);
export class BindingConflictError extends Error {}
export class RegistrationExpired extends Error {}
