import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Users } from '../lib/users.mjs';
import { createApp } from '../server.mjs';
import { createDemoFetch } from '../scripts/offline-runtime.js';

const adminPassword = 'admin-test-password-only';
const ownerPassword = 'owner-test-password-only';
const assigned = 'a'.repeat(64),
  other = 'b'.repeat(64);
const owner = {
  username: 'operator',
  displayName: '测试负责人',
  password: ownerPassword,
  instanceIds: [assigned],
  enabled: true,
};
async function directory(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'clawdeck-users-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function fixture(t) {
  const dir = await directory(t),
    calls = [];
  const docker = {
    connect: async () => {},
    request: async (method, url) => {
      calls.push([method, url]);
      if (method === 'POST') return {};
      if (url === '/info')
        return {
          Name: 'private-host',
          OperatingSystem: 'Linux',
          NCPU: 8,
          MemTotal: 1e9,
          ServerVersion: 'fixture',
        };
      if (url === '/containers/json?all=1')
        return [assigned, other].map((Id) => ({
          Id,
          Names: ['/openclaw-' + Id.slice(0, 4)],
          Image: 'fixture',
          State: 'running',
          Labels: {
            'io.clawdeck.managed': 'true',
            'io.clawdeck.url': 'https://example.com/private',
          },
        }));
      if (url.includes('/stats')) return {};
      if (url.includes('/logs')) return Buffer.from('fixture-log-content');
      const id = url.includes(other) ? other : assigned;
      return {
        Id: id,
        Name: '/openclaw-' + id.slice(0, 4),
        Config: { Labels: { 'io.clawdeck.managed': 'true' } },
        State: { Status: 'running' },
      };
    },
    exec: async () => {
      throw new Error('Owner must never exec');
    },
  };
  const server = await createApp({ auditDir: dir, password: adminPassword, docker });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const client = () => {
    let cookie = '';
    const call = async (route, input, headers = {}) => {
      const response = await fetch(base + route, {
        method: input === undefined ? 'GET' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Clawdeck-Request': '1',
          Cookie: cookie,
          ...headers,
        },
        ...(input === undefined ? {} : { body: JSON.stringify(input) }),
      });
      if (route === '/login' && response.ok)
        cookie = response.headers.get('set-cookie').split(';')[0];
      return { status: response.status, data: await response.json() };
    };
    return call;
  };
  const admin = client(),
    operator = client();
  assert.equal((await admin('/login', { password: adminPassword })).status, 200);
  return { dir, admin, operator, calls, client };
}
test('user store persists salted hashes, serializes duplicate creation, rejects corruption and failed saves', async (t) => {
  const dir = await directory(t),
    store = new Users(dir);
  await store.init(adminPassword);
  const results = await Promise.allSettled([store.save(owner), store.save(owner)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const user = store.list()[0];
  assert.equal(user.hash, undefined);
  const raw = await readFile(path.join(dir, 'users.json'), 'utf8');
  assert.ok(!raw.includes(ownerPassword));
  const restored = new Users(dir);
  await restored.init(adminPassword);
  assert.equal((await restored.authenticate(owner.username, ownerPassword)).id, user.id);
  assert.throws(() => store.save({ ...owner, role: 'admin' }), { status: 400 });
  const blocker = path.join(dir, 'blocked');
  await writeFile(blocker, 'fixture');
  store.file = path.join(blocker, 'users.json');
  await assert.rejects(store.save({ ...owner, version: user.version, enabled: false }, user.id));
  assert.equal(store.get(user.id).enabled, true);
  await writeFile(path.join(dir, 'users.json'), '{broken');
  await assert.rejects(new Users(dir).init(adminPassword), /用户数据库/);
});
test('owner receives only assigned status/logs/lifecycle; all administrative APIs deny direct access', async (t) => {
  const { admin, operator, calls } = await fixture(t);
  assert.equal((await admin('/users', owner)).status, 201);
  assert.equal(
    (await operator('/login', { username: owner.username, password: ownerPassword })).status,
    200,
  );
  const { data } = await operator('/overview');
  assert.deepEqual(
    data.instances.map((c) => c.id),
    [assigned],
  );
  assert.equal(data.server.name, '我的负责实例');
  for (const forbidden of ['private-host', other, 'example.com/private', 'hash', 'salt'])
    assert.ok(!JSON.stringify(data).includes(forbidden));
  assert.deepEqual(data.events, []);
  for (const route of ['/users', '/operations']) assert.equal((await operator(route)).status, 403);
  assert.equal((await operator('/users', owner)).status, 403);
  for (const action of [
    'config',
    'backups',
    'diagnostics',
    'clone-preview',
    'clone',
    'restore',
    'validate',
    'preview',
    'resources',
    'resources-preview',
  ]) {
    assert.equal((await operator(`/instances/${assigned}/${action}`)).status, 403, action);
    assert.equal((await operator(`/instances/${assigned}/${action}`, {})).status, 403, action);
  }
  const before = calls.length;
  for (const id of [other, assigned.slice(0, 12), 'openclaw-aaaa', 'missing'])
    assert.equal((await operator(`/instances/${id}/logs`)).status, 403);
  assert.equal(calls.length, before, 'unauthorized IDs never reach Docker');
  assert.equal((await operator(`/instances/${assigned}/logs`)).data.text, 'fixture-log-content');
  for (const action of ['start', 'stop', 'restart'])
    assert.equal((await operator(`/instances/${assigned}/${action}`, {})).status, 200);
  const audit = (await admin('/overview')).data.events;
  assert.ok(
    audit.some((e) => e.actor === 'operator' && e.instanceId === assigned && e.action === 'stop'),
  );
});
test('assignment, reset and disable revoke old sessions; account versions and exact IDs prevent stale changes', async (t) => {
  const { admin, operator } = await fixture(t);
  assert.equal(
    (await admin('/users', { ...owner, instanceIds: [assigned.slice(0, 12)] })).status,
    400,
  );
  let user = (await admin('/users', owner)).data.user;
  assert.equal(
    (await operator('/login', { username: owner.username, password: ownerPassword })).status,
    200,
  );
  const revoked = await admin('/users/' + user.id, { ...user, instanceIds: [] });
  assert.equal(revoked.status, 200);
  assert.equal((await operator('/overview')).status, 401);
  assert.equal((await admin('/users/' + user.id, user)).status, 409);
  user = revoked.data.user;
  await operator('/login', { username: owner.username, password: ownerPassword });
  assert.deepEqual((await operator('/overview')).data.instances, []);
  assert.equal((await operator(`/instances/${assigned}/start`, {})).status, 403);
  const reset = await admin('/users/' + user.id, {
    ...user,
    password: 'replacement-test-password',
  });
  user = reset.data.user;
  assert.equal((await operator('/overview')).status, 401);
  assert.equal(
    (await operator('/login', { username: owner.username, password: ownerPassword })).status,
    401,
  );
  assert.equal(
    (await operator('/login', { username: owner.username, password: 'replacement-test-password' }))
      .status,
    200,
  );
  assert.equal((await admin('/users/' + user.id, { ...user, enabled: false })).status, 200);
  assert.equal((await operator('/overview')).status, 401);
  assert.equal(
    (await operator('/login', { username: owner.username, password: 'replacement-test-password' }))
      .status,
    401,
  );
});
test('self password change verifies old password, revokes every session and does not leak credentials to audit', async (t) => {
  const { admin, operator, client, dir } = await fixture(t);
  await admin('/users', owner);
  const another = client();
  for (const call of [operator, another])
    await call('/login', { username: owner.username, password: ownerPassword });
  assert.equal(
    (
      await operator('/me/password', {
        currentPassword: 'wrong-test-password',
        password: 'changed-test-password',
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await operator('/me/password', {
        currentPassword: ownerPassword,
        password: 'changed-test-password',
      })
    ).status,
    200,
  );
  for (const call of [operator, another]) assert.equal((await call('/overview')).status, 401);
  assert.equal(
    (await operator('/login', { username: owner.username, password: 'changed-test-password' }))
      .status,
    200,
  );
  const audit = await readFile(path.join(dir, 'audit.jsonl'), 'utf8');
  assert.ok(!audit.includes(ownerPassword) && !audit.includes('changed-test-password'));
});
test('idempotency replay stays bound to actor and current authorization', async (t) => {
  const { admin, operator, calls } = await fixture(t);
  const user = (await admin('/users', owner)).data.user;
  await operator('/login', { username: owner.username, password: ownerPassword });
  const headers = { 'Idempotency-Key': 'test-shared-operation-key' };
  assert.equal((await admin(`/instances/${assigned}/stop`, {}, headers)).status, 200);
  assert.equal((await operator(`/instances/${assigned}/stop`, {}, headers)).status, 409);
  const ownHeaders = { 'Idempotency-Key': 'test-owner-operation-key' };
  assert.equal((await operator(`/instances/${assigned}/start`, {}, ownHeaders)).status, 200);
  assert.equal(
    (await operator(`/instances/${assigned}/start`, {}, ownHeaders)).data.replayed,
    true,
  );
  await admin('/users/' + user.id, { ...user, instanceIds: [] });
  await operator('/login', { username: owner.username, password: ownerPassword });
  assert.equal((await operator(`/instances/${assigned}/start`, {}, ownHeaders)).status, 403);
  assert.equal(calls.filter(([m]) => m === 'POST').length, 2);
});
test('offline demo supports account creation, assignment and switching with the same permission boundary', async () => {
  const fetch = createDemoFetch();
  const call = async (route, data) => {
    const res = await fetch(
      '/api' + route,
      data ? { method: 'POST', body: JSON.stringify(data) } : {},
    );
    return { status: res.status, data: await res.json() };
  };
  const created = await call('/users', { ...owner, instanceIds: ['atlas'] });
  assert.equal(created.status, 201);
  assert.ok(!JSON.stringify(created).includes(ownerPassword));
  await call('/demo/identity', { userId: created.data.user.id });
  assert.deepEqual(
    (await call('/overview')).data.instances.map((c) => c.id),
    ['atlas'],
  );
  assert.equal((await call('/users')).status, 403);
  assert.equal((await call('/instances/atlas/config')).status, 403);
  assert.equal((await call('/instances/code/logs')).status, 403);
  assert.equal((await call('/instances/atlas/stop', {})).status, 200);
  await call('/demo/identity', { userId: 'admin' });
  assert.equal((await call('/users')).data.users.length, 1);
});
