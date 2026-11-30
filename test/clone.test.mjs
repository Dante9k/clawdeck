import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { cloneConfig, cloneInput } from '../lib/clone-config.mjs';
import { cloneArchive } from '../lib/clone-tar.mjs';
import { prepareClone, createClone } from '../lib/clone.mjs';
const require = createRequire(import.meta.url);

test('clone schema drops nested secrets, auth, environment references and channels', () => {
  const source = {
    agents: {
      defaults: { model: { primary: 'p/main', fallbacks: ['p/backup'] } },
      list: [{ id: 'writer', model: 'p/main', agentDir: '/secret-auth', workspace: '/old' }],
    },
    models: {
      providers: {
        p: {
          apiKey: { source: 'env', id: 'SOURCE_KEY' },
          headers: { Authorization: 'Bearer test-secret' },
          baseUrl: 'https://example.com/v1',
          api: 'openai-completions',
          models: [
            {
              id: 'main',
              name: 'Main',
              apiKey: 'model-test-secret',
              compat: { headers: 'private' },
            },
          ],
        },
      },
    },
    env: { OPENAI_API_KEY: 'env-test-secret' },
    channels: { telegram: { botToken: 'channel-test-secret' } },
    auth: { profiles: {} },
  };
  const original = JSON.stringify(source),
    copy = cloneConfig(source);
  assert.equal(JSON.stringify(source), original);
  assert.deepEqual(copy.agents.defaults.model, source.agents.defaults.model);
  assert.equal(copy.models.providers.p.apiKey, '');
  assert.deepEqual(copy.channels, {});
  assert.equal(copy.agents.list[0].workspace, '/clawdeck/workspaces/agent-writer');
  for (const value of ['test-secret', 'SOURCE_KEY', 'headers', 'agentDir', '/old', 'profiles'])
    assert.ok(!JSON.stringify(copy).includes(value));
  for (const url of [
    'https://user:pass@example.com',
    'https://example.com?key=test',
    '${URL}',
    'file:///secret',
  ])
    assert.throws(() => cloneConfig({ models: { providers: { p: { baseUrl: url } } } }));
  assert.throws(() => cloneInput({ name: '../victim' }), { status: 400 });
  assert.throws(() => cloneInput({ name: 'copy', port: 80 }), { status: 400 });
});

test('workspace export copies memory, removes known and inline keys, skips sensitive and binary files', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdeck-clone-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(path.join(workspace, 'memory'), { recursive: true });
  fs.writeFileSync(
    path.join(workspace, 'MEMORY.md'),
    'Keep this memory. test-model-credential test-env-credential test-login-credential',
  );
  fs.writeFileSync(path.join(workspace, 'memory', 'day.md'), 'Project context');
  fs.writeFileSync(path.join(workspace, 'notes.md'), 'api_key = "unknown-test-credential"');
  fs.writeFileSync(path.join(workspace, 'test-model-credential.md'), 'sensitive filename');
  fs.writeFileSync(path.join(workspace, '.env'), 'not copied');
  fs.writeFileSync(path.join(workspace, 'auth-profiles.json'), '{}');
  fs.writeFileSync(path.join(workspace, 'large.txt'), 'x'.repeat(256 * 1024 + 1));
  fs.writeFileSync(path.join(workspace, 'image.bin'), Buffer.from([0, 255, 1]));
  const auth = path.join(root, 'agents/main/agent');
  fs.mkdirSync(auth, { recursive: true });
  fs.writeFileSync(
    path.join(auth, 'auth-profiles.json'),
    JSON.stringify({ profiles: { p: { key: 'test-login-credential' } } }),
  );
  const context = vm.createContext({
    require: (name) =>
      name === 'node:readline' ? { createInterface: () => ({ once() {} }) } : require(name),
    process: { env: { OPENCLAW_STATE_DIR: root, MODEL_API_KEY: 'test-env-credential' } },
    Buffer,
    TextDecoder,
  });
  vm.runInContext(
    fs.readFileSync(new URL('../lib/clone-export.cjs', import.meta.url), 'utf8'),
    context,
  );
  context.input = {
    config: {
      agents: { defaults: { workspace } },
      models: { providers: { p: { apiKey: 'test-model-credential' } } },
    },
  };
  const result = vm.runInContext('run(input)', context);
  const contents = result.files.map((f) => Buffer.from(f.data, 'base64').toString()).join('\n');
  assert.match(contents, /Keep this memory/);
  assert.match(contents, /Project context/);
  for (const secret of [
    'test-model-credential',
    'test-env-credential',
    'test-login-credential',
    'unknown-test-credential',
  ])
    assert.ok(!contents.includes(secret));
  assert.equal(result.redacted.length, 2);
  assert.equal(result.skipped.length, 5);
  assert.ok(!JSON.stringify(result).includes('test-model-credential'));
  assert.match(fs.readFileSync(path.join(workspace, 'MEMORY.md'), 'utf8'), /test-model-credential/);
});

test('archive contains only bounded regular files and owned directories, never traversal', () => {
  const archive = cloneArchive({ agents: {} }, [
    { path: 'workspaces/default/memory/day.md', data: Buffer.from('记忆').toString('base64') },
  ]);
  assert.ok(archive.includes(Buffer.from('记忆')));
  assert.ok(archive.includes(Buffer.from('state/openclaw.json')));
  assert.equal(archive.toString('ascii', 108, 115), '0001750');
  for (const bad of [
    'workspaces/../auth.json',
    '/etc/passwd',
    'workspaces/default/../../x',
    'workspaces/default/one\\two',
  ])
    assert.throws(() => cloneArchive({}, [{ path: bad, data: '' }]));
  assert.throws(() =>
    cloneArchive({}, [
      { path: 'workspaces/default/x', data: Buffer.alloc(256 * 1024 + 1).toString('base64') },
    ]),
  );
});

function dockerFixture() {
  const calls = [];
  let labels, volumeLabels;
  const plan = {
    revision: 'current',
    config: cloneConfig({}),
    exported: { files: [] },
    image: {
      Id: 'sha256:source',
      Config: {
        Env: ['OPENAI_API_KEY=image-test-secret', 'NODE_OPTIONS=--require=/secret.js'],
        Labels: {},
      },
    },
    limits: { Memory: 1024 ** 3, NanoCpus: 1e9 },
  };
  const docker = {
    request: async (method, route, body) => {
      calls.push({ method, route, body });
      if (route === '/containers/new-copy/json')
        throw Object.assign(new Error('missing'), { status: 404 });
      if (route === '/volumes/create') {
        volumeLabels = body.Labels;
        return body;
      }
      if (route.startsWith('/containers/create?')) {
        labels = body.Labels;
        return { Id: 'new-id' };
      }
      if (route === '/containers/new-id/json')
        return { Config: { Labels: labels }, State: { Running: true } };
      if (method === 'GET' && route.startsWith('/volumes/')) return { Labels: volumeLabels };
      return {};
    },
  };
  return { calls, plan, docker };
}
test('clone pins source image, isolates storage and environment, and sends private archive in the body', async () => {
  const f = dockerFixture();
  let validated = false;
  const result = await createClone(
    f.docker,
    f.plan,
    { name: 'new-copy', revision: 'current' },
    'operation-id',
    async (config) => {
      validated = true;
      assert.equal(config.gateway.auth.mode, 'token');
    },
    () => assert.ok(validated),
  );
  assert.equal(result.id, 'new-id');
  const payload = f.calls.find((c) => c.route.startsWith('/containers/create?')).body;
  assert.deepEqual(
    payload.Env.filter((x) => x.startsWith('OPENAI_API_KEY')),
    ['OPENAI_API_KEY='],
  );
  assert.ok(!JSON.stringify(payload).includes('image-test-secret'));
  assert.equal(payload.User, '1000:1000');
  assert.equal(payload.HostConfig.Mounts.length, 1);
  assert.equal(payload.HostConfig.Mounts[0].VolumeOptions.NoCopy, true);
  assert.equal(payload.HostConfig.PortBindings['18789/tcp'][0].HostIp, '127.0.0.1');
  assert.ok(Buffer.isBuffer(f.calls.find((c) => c.method === 'PUT').body));
});
test('stale previews and name conflicts cause no Docker mutations; uncertain errors do not delete resources', async () => {
  const f = dockerFixture();
  await assert.rejects(
    createClone(
      f.docker,
      f.plan,
      { name: 'new-copy', revision: 'old' },
      'operation-id',
      async () => {},
      () => {},
    ),
    { status: 409 },
  );
  assert.equal(f.calls.length, 0);
  const original = f.docker.request;
  f.docker.request = async (method, route, body) => {
    if (route === '/containers/new-copy/json') return { Id: 'existing' };
    return original(method, route, body);
  };
  await assert.rejects(
    createClone(
      f.docker,
      f.plan,
      { name: 'new-copy', revision: 'current' },
      'operation-id',
      async () => {},
      () => {},
    ),
    { status: 409 },
  );
  assert.equal(f.calls.length, 0);
  f.docker.request = async (method, route, body) => {
    if (method === 'PUT') throw new Error('timeout');
    return original(method, route, body);
  };
  await assert.rejects(
    createClone(
      f.docker,
      f.plan,
      { name: 'new-copy', revision: 'current' },
      'operation-id',
      async () => {},
      () => {},
    ),
    /timeout/,
  );
  assert.ok(!f.calls.some((c) => c.method === 'DELETE'));
});
test('preparation rejects unapproved instances and automatic image volumes', async () => {
  const details = { State: { Status: 'running' }, Config: { Labels: {} }, Image: 'source' };
  const docker = {
    request: async (_method, route) =>
      route.includes('/images/')
        ? { Os: 'linux', Config: { Volumes: { '/credentials': {} } } }
        : details,
  };
  await assert.rejects(prepareClone(docker, { id: 'source' }, { config: {} }), { status: 409 });
  details.Config.Labels['io.clawdeck.managed'] = 'true';
  await assert.rejects(prepareClone(docker, { id: 'source' }, { config: {} }), { status: 422 });
});
