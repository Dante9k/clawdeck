import { fail } from './http.mjs';

export const MiB = 1024 ** 2;
const number = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);
const resourceKeys = [
  'NanoCpus',
  'CpuPeriod',
  'CpuQuota',
  'Memory',
  'MemorySwap',
  'MemoryReservation',
  'PidsLimit',
];

export function resourceLimits(host = {}) {
  return {
    cpus:
      host.NanoCpus > 0
        ? host.NanoCpus / 1e9
        : host.CpuQuota > 0
          ? host.CpuQuota / (host.CpuPeriod || 100000)
          : null,
    memoryMiB: host.Memory > 0 ? host.Memory / MiB : null,
    pids: host.PidsLimit > 0 ? host.PidsLimit : null,
  };
}

// Return only resource fields; Docker inspect also contains credentials and host paths.
export function resourceSnapshot(details, info, stats) {
  const host = details.HostConfig || {};
  const raw = Object.fromEntries(resourceKeys.map((key) => [key, number(host[key])]));
  raw.CpusetCpus = String(host.CpusetCpus || '').slice(0, 256);
  const live = ['running', 'paused'].includes(details.State?.Status);
  return {
    id: details.Id,
    state: details.State?.Status,
    raw,
    limits: resourceLimits(raw),
    host: { cpus: number(info.NCPU), memoryMiB: Math.floor(number(info.MemTotal) / MiB) },
    supported: {
      linux: info.OSType === 'linux',
      cpu: info.CpuCfsQuota === true && info.CpuCfsPeriod === true,
      memory: info.MemoryLimit === true,
      swap: info.SwapLimit === true,
      pids: info.PidsLimit === true,
    },
    usage: {
      memoryMiB: live
        ? number(stats?.memory_stats?.usage, null) === null
          ? null
          : stats.memory_stats.usage / MiB
        : 0,
      pids: live ? number(stats?.pids_stats?.current, null) : 0,
    },
    compose: {
      project: String(details.Config?.Labels?.['com.docker.compose.project'] || '').slice(0, 128),
      service: String(details.Config?.Labels?.['com.docker.compose.service'] || '').slice(0, 128),
    },
  };
}

export function resourceVersion(snapshot) {
  const { usage, revision, ...stable } = snapshot;
  return stable;
}

export function planResources(snapshot, input) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !['cpus', 'memoryMiB', 'pids', 'revision'].includes(key))
  )
    throw fail(400, '仅支持 CPU、内存和进程数限制。');
  if (!snapshot.supported.linux) throw fail(409, '资源调整仅支持 Linux Docker Engine。');
  if (!['running', 'paused', 'created', 'exited'].includes(snapshot.state))
    throw fail(409, '当前容器状态不支持资源调整，请稍后重新读取。');
  const { raw, limits, supported, usage } = snapshot;
  const update = {},
    changes = [],
    warnings = [];
  const add = (field, label, before, after) => changes.push({ field, label, before, after });
  const check = (key, min, max, integer) => {
    const v = input[key];
    if (
      typeof v !== 'number' ||
      !Number.isFinite(v) ||
      v < min ||
      v > max ||
      (integer ? !Number.isInteger(v) : Math.abs(v * 100 - Math.round(v * 100)) > 1e-7)
    )
      throw fail(400, `${key} 应为 ${min}–${max} 的${integer ? '整数' : '数字（最多两位小数）'}。`);
    return v;
  };
  if (input.cpus !== undefined) {
    const v = check('cpus', 0.1, Math.min(snapshot.host.cpus, 1024), false);
    if (!supported.cpu) throw fail(409, '宿主机未启用 CPU 配额控制。');
    if (v !== limits.cpus) {
      if (raw.NanoCpus > 0 || (raw.CpuPeriod <= 0 && raw.CpuQuota <= 0))
        update.NanoCpus = Math.round(v * 1e9);
      else {
        update.CpuPeriod = raw.CpuPeriod || 100000;
        update.CpuQuota = Math.round(v * update.CpuPeriod);
        if (update.CpuQuota < 1000) throw fail(400, '此 CPU 周期下配额过低，请增大 CPU 限制。');
      }
      add('cpus', 'CPU（核）', limits.cpus, v);
    }
  }
  if (input.memoryMiB !== undefined) {
    const v = check('memoryMiB', 64, snapshot.host.memoryMiB, true);
    if (!supported.memory) throw fail(409, '宿主机未启用内存限制。');
    if (v !== limits.memoryMiB) {
      if (v * MiB < raw.MemoryReservation) throw fail(409, '内存上限不能低于现有内存保留值。');
      if (
        (limits.memoryMiB === null || v < limits.memoryMiB) &&
        ['running', 'paused'].includes(snapshot.state)
      ) {
        if (usage.memoryMiB === null) throw fail(409, '无法读取内存用量，暂不允许缩小上限。');
        const floor = Math.ceil(usage.memoryMiB + Math.max(64, usage.memoryMiB * 0.2));
        if (v < floor)
          throw fail(409, `当前内存用量需要至少 ${floor} MiB（含安全余量），请提高上限。`);
      }
      update.Memory = v * MiB;
      // Preserve the finite swap allowance, or the existing unlimited policy.
      update.MemorySwap =
        !supported.swap || raw.MemorySwap === -1
          ? -1
          : update.Memory +
            (raw.Memory > 0 && raw.MemorySwap > 0
              ? Math.max(0, raw.MemorySwap - raw.Memory)
              : update.Memory);
      add('memoryMiB', '内存（MiB）', limits.memoryMiB, v);
      add(
        'memorySwapMiB',
        '内存 + swap（MiB）',
        raw.MemorySwap > 0 ? raw.MemorySwap / MiB : null,
        update.MemorySwap > 0 ? update.MemorySwap / MiB : null,
      );
      warnings.push('内存检查包含缓存并预留余量；用量仍可能在提交后增长，过低的上限可能触发 OOM。');
      if (!supported.swap) warnings.push('宿主机不支持 swap 限额，本次仅限制物理内存。');
    }
  }
  if (input.pids !== undefined) {
    const v = check('pids', 32, 65536, true);
    if (!supported.pids) throw fail(409, '宿主机未启用进程数限制。');
    if (v !== limits.pids) {
      if (
        (limits.pids === null || v < limits.pids) &&
        ['running', 'paused'].includes(snapshot.state)
      ) {
        if (usage.pids === null) throw fail(409, '无法读取进程数，暂不允许缩小上限。');
        if (v < usage.pids + 16)
          throw fail(409, `进程数上限至少需要 ${usage.pids + 16}（含线程和安全余量）。`);
      }
      update.PidsLimit = v;
      add('pids', '进程 / 线程数', limits.pids, v);
    }
  }
  if (!changes.length) throw fail(400, '请填写至少一项不同于当前值的资源上限；留空表示保留。');
  warnings.push('资源上限不是预留资源，各容器仍共享宿主机容量。');
  if (raw.CpusetCpus) warnings.push(`现有 CPU 绑定 ${raw.CpusetCpus} 保持不变。`);
  if (!['running', 'paused'].includes(snapshot.state))
    warnings.push('容器已停止，资源限制将在下次启动时生效。');
  warnings.push(
    '调整保存在当前容器中。请将下方片段合并到原 Compose 服务（或更新原创建命令）；重建容器会采用部署文件中的值。',
  );
  const yaml = [];
  if (update.NanoCpus) yaml.push(`cpus: ${JSON.stringify(String(update.NanoCpus / 1e9))}`);
  if (update.CpuPeriod)
    yaml.push(`cpu_period: ${update.CpuPeriod}`, `cpu_quota: ${update.CpuQuota}`);
  if (update.Memory)
    yaml.push(`mem_limit: ${update.Memory}`, `memswap_limit: ${update.MemorySwap}`);
  if (update.PidsLimit) yaml.push(`pids_limit: ${update.PidsLimit}`);
  return { update, changes, warnings, composeSnippet: yaml.join('\n') };
}

export function demoResources(c, server) {
  return resourceSnapshot(
    {
      Id: c.id,
      State: { Status: c.state },
      HostConfig: c.resourceConfig,
      Config: {
        Labels:
          c.project === 'ClawDeck'
            ? {}
            : { 'com.docker.compose.project': c.project, 'com.docker.compose.service': 'openclaw' },
      },
    },
    {
      NCPU: server.cpus,
      MemTotal: server.memory,
      OSType: 'linux',
      CpuCfsQuota: true,
      CpuCfsPeriod: true,
      MemoryLimit: true,
      SwapLimit: true,
      PidsLimit: true,
    },
    { memory_stats: { usage: c.memory }, pids_stats: { current: 24 } },
  );
}

export function applyDemoResources(c, plan) {
  Object.assign(c.resourceConfig, plan.update);
  c.resourceLimits = resourceLimits(c.resourceConfig);
  c.memoryLimit = c.resourceConfig.Memory;
}
