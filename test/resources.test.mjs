import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';
import { MiB, planResources, resourceSnapshot, resourceVersion } from '../lib/resources-core.mjs';
import { withResourceRevision } from '../lib/resources.mjs';
import { createDemoFetch } from '../scripts/offline-runtime.js';

const id = 'c'.repeat(64);
const info = {
  OSType: 'linux',
  NCPU: 8,
  MemTotal: 16 * 1024 * MiB,
  CpuCfsQuota: true,
  CpuCfsPeriod: true,
  MemoryLimit: true,
  SwapLimit: true,
  PidsLimit: true,
};
const details = () => ({
  Id: id,
  Name: '/fixture-openclaw',
  State: { Status: 'running' },
  HostConfig: { NanoCpus: 2e9, Memory: 2048 * MiB, MemorySwap: 3072 * MiB, PidsLimit: 256 },
  Config: { Labels: { 'io.clawdeck.managed': 'true' }, Env: ['fixture-secret-env'] },
});
const stats = () => ({
  memory_stats: { usage: 300 * MiB, stats: { inactive_file: 290 * MiB } },
  pids_stats: { current: 24 },
});
const snapshot = (d = details(), i = info, s = stats()) =>
  withResourceRevision(resourceSnapshot(d, i, s));

test('resource snapshots exclude credentials; revision tracks limits/state/capabilities but not fluctuating usage', () => {
  const a = snapshot();
  assert.ok(!JSON.stringify(a).includes('fixture-secret'));
  const s = stats();
  s.memory_stats.usage++;
  assert.equal(a.revision, snapshot(details(), info, s).revision);
  const d = details();
  d.State.Status = 'exited';
  assert.notEqual(a.revision, snapshot(d).revision);
  assert.notEqual(a.revision, snapshot(details(), { ...info, SwapLimit: false }).revision);
  assert.ok(!Object.hasOwn(resourceVersion(a), 'usage'));
});

test('CPU limits preserve NanoCpus or existing CFS period/quota mode and unrelated settings', () => {
  assert.deepEqual(planResources(snapshot(), { cpus: 1.5 }).update, { NanoCpus: 1500000000 });
  const d = details();
  Object.assign(d.HostConfig, {
    NanoCpus: 0,
    CpuPeriod: 50000,
    CpuQuota: 100000,
    CpusetCpus: '0-1',
  });
  const plan = planResources(snapshot(d), { cpus: 1.25 });
  assert.deepEqual(plan.update, { CpuPeriod: 50000, CpuQuota: 62500 });
  assert.match(plan.composeSnippet, /cpu_period: 50000/);
  assert.ok(plan.warnings.some((v) => v.includes('0-1')));
  d.HostConfig.CpuPeriod = 1000;
  assert.throws(() => planResources(snapshot(d), { cpus: 0.1 }), /配额过低/);
});

test('memory updates preserve finite swap allowance, unlimited swap and reservations', () => {
  assert.deepEqual(planResources(snapshot(), { memoryMiB: 4096 }).update, {
    Memory: 4096 * MiB,
    MemorySwap: 5120 * MiB,
  });
  const d = details();
  d.HostConfig.MemorySwap = -1;
  assert.equal(planResources(snapshot(d), { memoryMiB: 4096 }).update.MemorySwap, -1);
  d.HostConfig.MemorySwap = d.HostConfig.Memory;
  assert.equal(planResources(snapshot(d), { memoryMiB: 4096 }).update.MemorySwap, 4096 * MiB);
  d.HostConfig.MemoryReservation = 1024 * MiB;
  assert.throws(() => planResources(snapshot(d), { memoryMiB: 512 }), /保留值/);
  const plan = planResources(snapshot(details(), { ...info, SwapLimit: false }), {
    memoryMiB: 4096,
  });
  assert.equal(plan.update.MemorySwap, -1);
  assert.ok(plan.warnings.some((v) => v.includes('不支持 swap')));
});

test('shrink safety uses raw memory including cache, enforces headroom, and refuses unknown usage', () => {
  assert.throws(() => planResources(snapshot(), { memoryMiB: 350 }), /至少 364/);
  assert.equal(planResources(snapshot(), { memoryMiB: 400 }).update.Memory, 400 * MiB);
  assert.throws(
    () => planResources(snapshot(details(), info, {}), { memoryMiB: 512 }),
    /无法读取内存/,
  );
  assert.doesNotThrow(() => planResources(snapshot(details(), info, {}), { memoryMiB: 4096 }));
  const d = details();
  d.HostConfig.Memory = 0;
  d.HostConfig.MemorySwap = 0;
  assert.throws(() => planResources(snapshot(d), { memoryMiB: 350 }), /至少/);
  assert.equal(planResources(snapshot(d), { memoryMiB: 400 }).update.MemorySwap, 800 * MiB);
  assert.throws(() => planResources(snapshot(), { pids: 32 }), /至少需要 40/);
  assert.throws(() => planResources(snapshot(details(), info, {}), { pids: 64 }), /无法读取进程数/);
});

test('validation rejects unknown fields, non-numeric/unlimited values, unsupported kernels and transition states', () => {
  for (const input of [
    {},
    { cpus: '1' },
    { cpus: 9 },
    { cpus: 1.234 },
    { cpus: 0 },
    { memoryMiB: null },
    { memoryMiB: 64.5 },
    { memoryMiB: 20000 },
    { pids: -1 },
    { Memory: 1 },
    { cpus: 2 },
  ])
    assert.throws(() => planResources(snapshot(), input), { status: 400 });
  for (const [cap, input] of [
    ['CpuCfsQuota', { cpus: 1 }],
    ['MemoryLimit', { memoryMiB: 4096 }],
    ['PidsLimit', { pids: 512 }],
  ])
    assert.throws(() => planResources(snapshot(details(), { ...info, [cap]: false }), input), {
      status: 409,
    });
  assert.throws(
    () => planResources(snapshot(details(), { ...info, OSType: 'windows' }), { cpus: 1 }),
    /Linux/,
  );
  const d = details();
  d.State.Status = 'restarting';
  assert.throws(() => planResources(snapshot(d), { cpus: 1 }), { status: 409 });
  d.State.Status = 'exited';
  assert.equal(planResources(snapshot(d), { memoryMiB: 64, pids: 32 }).update.Memory, 64 * MiB);
});

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'clawdeck-resource-test-'));
  const state = { details: details(), stats: stats(), updates: [], mode: 'ok' };
  const docker = {
    connect: async () => {},
    async request(method, route, body) {
      if (route === '/info') return info;
      if (route.endsWith('/json')) return structuredClone(state.details);
      if (route.includes('/stats?')) return state.stats;
      if (route.endsWith('/update') && method === 'POST') {
        state.updates.push(body);
        if (state.mode === 'timeout') throw new Error('fixture timeout after submit');
        if (state.mode === 'wait') await state.barrier;
        if (state.mode !== 'discard') Object.assign(state.details.HostConfig, body);
        return { Warnings: [] };
      }
      throw new Error('Unexpected Docker request ' + route);
    },
    exec: async () => {
      throw new Error('Resource updates must not exec OpenClaw');
    },
  };
  const app = await createApp({
    docker,
    password: 'fixture-resource-admin-password',
    auditDir: directory,
  });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => app.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  let cookie = '';
  const request = async (route, input, key = 'fixture-resource-operation-key') => {
    const response = await fetch(`http://127.0.0.1:${app.address().port}/api${route}`, {
      method: input === undefined ? 'GET' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Clawdeck-Request': '1',
        Cookie: cookie,
        'Idempotency-Key': key,
      },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    });
    return { code: response.status, value: await response.json(), response };
  };
  const login = await request('/login', { password: 'fixture-resource-admin-password' });
  cookie = login.response.headers.get('set-cookie').split(';')[0];
  return { state, request, route: `/instances/${id}/resources` };
}

test('HTTP preview is read-only, apply verifies limits, replay updates once, and audit identifies changes', async (t) => {
  const f = await fixture(t),
    current = (await f.request(f.route)).value;
  const input = { revision: current.revision, cpus: 1, memoryMiB: 1024, pids: 128 };
  assert.equal((await f.request(f.route + '-preview', input)).code, 200);
  assert.equal(f.state.updates.length, 0);
  const applied = await f.request(f.route, input);
  assert.equal(applied.code, 200);
  assert.equal(applied.value.snapshot.limits.cpus, 1);
  assert.equal((await f.request(f.route, input)).value.replayed, true);
  assert.equal(f.state.updates.length, 1);
  assert.equal((await f.request(f.route, { ...input, cpus: 3 })).code, 409);
  const ops = (await f.request('/operations')).value.operations;
  assert.equal(ops[0].actor, 'admin');
  assert.equal(ops[0].status, 'success');
});

test('apply rechecks live usage and rejects stale preview, revoked management or unsafe shrink before update', async (t) => {
  const f = await fixture(t),
    current = (await f.request(f.route)).value;
  const input = { revision: current.revision, memoryMiB: 512 };
  assert.equal((await f.request(f.route + '-preview', input)).code, 200);
  f.state.stats.memory_stats.usage = 500 * MiB;
  assert.equal((await f.request(f.route, input, 'fixture-high-usage-key')).code, 409);
  f.state.details.HostConfig.NanoCpus = 3e9;
  assert.equal((await f.request(f.route, { ...input, cpus: 1 }, 'fixture-stale-key-01')).code, 409);
  f.state.details.Config.Labels['io.clawdeck.managed'] = 'false';
  assert.equal((await f.request(f.route, input, 'fixture-revoked-key')).code, 403);
  assert.equal(f.state.updates.length, 0);
});

for (const mode of ['timeout', 'discard'])
  test(`uncertain Docker ${mode} records unknown and never retries automatically`, async (t) => {
    const f = await fixture(t),
      current = (await f.request(f.route)).value;
    f.state.mode = mode;
    const input = { revision: current.revision, cpus: 1 };
    const result = await f.request(f.route, input);
    assert.ok(result.code >= 500);
    assert.equal(result.value.status, 'unknown');
    assert.equal((await f.request(f.route, input)).value.replayed, true);
    assert.equal(f.state.updates.length, 1);
  });

test('per-instance lock prevents overlapping resource updates', async (t) => {
  const f = await fixture(t),
    current = (await f.request(f.route)).value;
  let release;
  f.state.mode = 'wait';
  f.state.barrier = new Promise((resolve) => {
    release = resolve;
  });
  const first = f.request(f.route, { revision: current.revision, cpus: 1 });
  while (!f.state.updates.length) await new Promise((resolve) => setImmediate(resolve));
  try {
    assert.equal(
      (await f.request(f.route, { revision: current.revision, cpus: 3 }, 'fixture-overlap-key'))
        .code,
      409,
    );
  } finally {
    release();
  }
  assert.equal((await first).code, 200);
  assert.equal(f.state.updates.length, 1);
});

test('offline demo uses the same resource validation and persists updates for stopped instances', async () => {
  const fetch = createDemoFetch();
  const route = '/api/instances/lab/resources';
  const current = await (await fetch(route)).json();
  const input = { revision: current.revision, cpus: 1, memoryMiB: 512, pids: 64 };
  const post = (url, body) => fetch(url, { method: 'POST', body: JSON.stringify(body) });
  assert.equal((await post(route + '-preview', input)).status, 200);
  assert.equal((await post(route, input)).status, 200);
  assert.equal((await (await fetch(route)).json()).limits.memoryMiB, 512);
  assert.equal((await post(route, input)).status, 409);
});
