import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { cloneConfig, cloneInput } from './clone-config.mjs';
import { cloneArchive } from './clone-tar.mjs';
import { revision } from './config.mjs';
import { fail } from './http.mjs';

const exporter = await readFile(new URL('./clone-export.cjs', import.meta.url), 'utf8');
const launcher = await readFile(new URL('./clone-launch.cjs', import.meta.url), 'utf8');
const OWNER = 'io.clawdeck.clone-operation';
export async function prepareClone(docker, source, current) {
  const details = await docker.request('GET', `/containers/${source.id}/json`);
  if (
    details.State?.Status !== 'running' ||
    details.Config?.Labels?.['io.clawdeck.managed'] !== 'true'
  )
    throw fail(409, '源实例状态或管理授权已变化。');
  const image = await docker.request('GET', `/images/${encodeURIComponent(details.Image)}/json`);
  if (image.Os !== 'linux' || Object.keys(image.Config?.Volumes || {}).length)
    throw fail(422, '复制仅支持不声明自动数据卷的 Linux 镜像；请使用可信的干净 OpenClaw 镜像。');
  let config;
  try {
    config = cloneConfig(current.config);
  } catch {
    throw fail(422, '模型或 Agent 配置无法安全复制，请检查 ID、Base URL 和变量引用。');
  }
  const exported = await docker.exec(source.id, exporter, { config: current.config });
  const limits = {
    Memory: details.HostConfig?.Memory || 2 * 1024 ** 3,
    NanoCpus: details.HostConfig?.NanoCpus || 2e9,
  };
  const hash = revision({
    revision: current.revision,
    image: details.Image,
    files: exported.files,
    limits,
  });
  try {
    cloneArchive(config, exported.files);
  } catch {
    throw fail(422, '工作区文件路径或体积不适合复制，请先整理。');
  }
  return { config, exported, image, limits, revision: hash };
}
export function cloneReport(plan) {
  return {
    revision: plan.revision,
    files: plan.exported.files.length,
    bytes: plan.exported.bytes,
    skipped: plan.exported.skipped,
    redacted: plan.exported.redacted,
    image: plan.image.Id,
  };
}
export async function createClone(docker, plan, input, operationId, validate, submitted) {
  const { name, port } = cloneInput(input);
  if (input.revision !== plan.revision) throw fail(409, '源配置或工作区已变化，请重新预览后复制。');
  // Names are reserved by Docker atomically. Existing resources are never adopted or deleted.
  const owner = randomBytes(16).toString('hex');
  const volume = 'clawdeck-copy-' + owner;
  const config = {
    ...plan.config,
    gateway: {
      mode: 'local',
      bind: 'lan',
      port: 18789,
      auth: { mode: 'token', token: randomBytes(32).toString('hex') },
    },
  };
  await validate(config);
  const archive = cloneArchive(config, plan.exported.files);
  const env = new Map((plan.image.Config?.Env || []).map((entry) => [entry.split('=')[0], '']));
  for (const [key, value] of Object.entries({
    PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: '/clawdeck',
    OPENCLAW_STATE_DIR: '/clawdeck/state',
    OPENCLAW_CONFIG_PATH: '/clawdeck/state/openclaw.json',
    NODE_ENV: 'production',
  }))
    env.set(key, value);
  let createdId,
    volumeCreated = false;
  try {
    // A conflict must stop before touching the destination, including an existing volume.
    try {
      await docker.request('GET', `/containers/${encodeURIComponent(name)}/json`);
      throw fail(409, '容器名称已存在，请换一个名称。');
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    submitted();
    const result = await docker.request('POST', '/volumes/create', {
      Name: volume,
      Labels: { [OWNER]: owner, 'io.clawdeck.operation': operationId },
    });
    if (result.Name !== volume || result.Labels?.[OWNER] !== owner)
      throw fail(409, '数据卷归属不匹配，复制已停止。');
    volumeCreated = true;
    const created = await docker.request(
      'POST',
      `/containers/create?name=${encodeURIComponent(name)}`,
      {
        Image: plan.image.Id,
        User: '1000:1000',
        WorkingDir: '/',
        Entrypoint: ['node', '-e', launcher],
        Cmd: [],
        Env: [...env].map(([k, v]) => `${k}=${v}`),
        Labels: {
          ...Object.fromEntries(Object.keys(plan.image.Config?.Labels || {}).map((k) => [k, ''])),
          'io.clawdeck.managed': 'true',
          'io.clawdeck.name': name,
          'io.clawdeck.url': '',
          'io.clawdeck.config-path': '/clawdeck/state/openclaw.json',
          'io.clawdeck.description': '配置与工作区副本 · 需独立模型密钥',
          [OWNER]: owner,
          'io.clawdeck.operation': operationId,
        },
        ExposedPorts: { '18789/tcp': {} },
        Healthcheck: { Test: ['NONE'] },
        HostConfig: {
          ...plan.limits,
          PidsLimit: 256,
          CapDrop: ['ALL'],
          SecurityOpt: ['no-new-privileges:true'],
          Init: true,
          NetworkMode: 'bridge',
          RestartPolicy: { Name: 'unless-stopped' },
          LogConfig: { Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '3' } },
          Mounts: [
            {
              Type: 'volume',
              Source: volume,
              Target: '/clawdeck',
              VolumeOptions: { NoCopy: true },
            },
          ],
          PortBindings: {
            '18789/tcp': [{ HostIp: '127.0.0.1', HostPort: port ? String(port) : '' }],
          },
        },
      },
    );
    createdId = created.Id;
    await docker.request(
      'PUT',
      `/containers/${createdId}/archive?path=/clawdeck&noOverwriteDirNonDir=true&copyUIDGID=true`,
      archive,
    );
    await docker.request('POST', `/containers/${createdId}/start`);
    const details = await docker.request('GET', `/containers/${createdId}/json`);
    if (!details.State?.Running)
      throw fail(422, '副本未保持运行，复制失败；请检查镜像与 OpenClaw CLI 兼容性。');
    return {
      id: createdId,
      name,
      volume,
      files: plan.exported.files.length,
      port: details.NetworkSettings?.Ports?.['18789/tcp']?.[0]?.HostPort,
      warning: '副本已创建；请填写独立模型 API Key 和渠道。容器运行不代表模型已连通。',
    };
  } catch (error) {
    // On ambiguous transport failure keep resources for inspection; do not infer failure.
    if (!error.status || error.status >= 500) throw error;
    let cleanupFailed = false;
    if (createdId) {
      try {
        const details = await docker.request('GET', `/containers/${createdId}/json`);
        if (details.Config?.Labels?.[OWNER] !== owner) throw new Error('ownership');
        await docker.request('DELETE', `/containers/${createdId}?force=true&v=true`);
      } catch {
        cleanupFailed = true;
      }
    }
    if (volumeCreated && !cleanupFailed) {
      try {
        const details = await docker.request('GET', `/volumes/${volume}`);
        if (details.Labels?.[OWNER] !== owner) throw new Error('ownership');
        await docker.request('DELETE', `/volumes/${volume}`);
      } catch {
        cleanupFailed = true;
      }
    }
    if (cleanupFailed)
      throw fail(503, '复制失败且资源清理未完成，请按操作编号检查新建容器和数据卷。');
    throw error;
  }
}
