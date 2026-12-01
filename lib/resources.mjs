import { fail } from './http.mjs';
import { revision } from './config.mjs';
import { resourceSnapshot, resourceVersion } from './resources-core.mjs';

export async function readResources(docker, id) {
  const [details, info] = await Promise.all([
    docker.request('GET', `/containers/${id}/json`),
    docker.request('GET', '/info'),
  ]);
  if (details.Id !== id || details.Config?.Labels?.['io.clawdeck.managed'] !== 'true')
    throw fail(403, '容器接入状态已变化，请刷新。');
  let stats;
  if (['running', 'paused'].includes(details.State?.Status)) {
    try {
      stats = await docker.request('GET', `/containers/${id}/stats?stream=false&one-shot=true`);
    } catch {}
  }
  return withResourceRevision(resourceSnapshot(details, info, stats));
}

export function withResourceRevision(snapshot) {
  return { ...snapshot, revision: revision(resourceVersion(snapshot)) };
}

export function verifyResourceUpdate(snapshot, update) {
  if (Object.entries(update).some(([key, value]) => snapshot.raw[key] !== value))
    throw fail(502, 'Docker 未确认全部资源限制；请重新读取实际值，勿直接重试。');
}
