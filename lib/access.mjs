import { fail } from './http.mjs';

export const ownerActions = new Set(['start', 'stop', 'restart', 'logs']);
export function requireAdmin(user) {
  if (user.role !== 'admin') throw fail(403, '此功能仅限管理员。');
}
export function authorizeInstance(user, id, action) {
  if (user.role === 'admin') return;
  if (!user.instanceIds.includes(id) || !ownerActions.has(action))
    throw fail(403, '无权访问该实例或执行此操作。');
}
export function scopedOverview(user, data) {
  if (user.role === 'admin') return data;
  // Explicit status-only projection: never expose cached model/channel summaries or URLs.
  const fields = [
    'id',
    'name',
    'container',
    'state',
    'health',
    'cpu',
    'memory',
    'memoryLimit',
    'resourceLimits',
    'startedAt',
    'writable',
  ];
  return {
    instances: data.instances
      .filter((c) => user.instanceIds.includes(c.id))
      .map((c) => Object.fromEntries(fields.map((key) => [key, c[key]]))),
    server: { name: '我的负责实例' },
  };
}
