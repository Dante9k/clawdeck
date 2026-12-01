// Linux Docker integration against a clearly labelled CLI fixture, not OpenClaw.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
const suffix = randomBytes(6).toString('hex'),
  gateway = 'clawdeck-test-gateway-' + suffix,
  panel = 'clawdeck-test-panel-' + suffix;
const image = 'clawdeck-fixture:' + suffix,
  password = randomBytes(24).toString('hex');
const docker = (...args) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    timeout: 120000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
let cookie = '',
  base = '',
  cloneVolume;
const cloneName = 'clawdeck-test-copy-' + suffix;
async function request(route, method = 'GET', body = {}, extra = {}, expectedStatus = 200) {
  const response = await fetch(base + '/api' + route, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Clawdeck-Request': '1',
      Cookie: cookie,
      ...extra,
    },
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(75000),
  });
  const value = await response.json();
  assert.equal(response.status, expectedStatus, JSON.stringify(value));
  return { response, value };
}
async function ready(check) {
  for (let i = 0; i < 40; i++) {
    try {
      await check();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error('Container readiness timed out');
}
try {
  docker('build', '-t', image, 'test/fixtures');
  const id = docker(
    'run',
    '-d',
    '--name',
    gateway,
    '--label',
    'io.clawdeck.managed=true',
    '--cpu-period',
    '100000',
    '--cpu-quota',
    '200000',
    '--tmpfs',
    '/state',
    image,
  );
  await ready(() =>
    docker('exec', gateway, 'node', '-e', "require('node:fs').accessSync('/state/openclaw.json')"),
  );
  docker(
    'run',
    '-d',
    '--name',
    panel,
    '--read-only',
    '--tmpfs',
    '/data',
    '--tmpfs',
    '/tmp',
    '-v',
    '/var/run/docker.sock:/var/run/docker.sock',
    '-p',
    '127.0.0.1::3210',
    '-e',
    'PANEL_PASSWORD=' + password,
    'clawdeck:ci',
  );
  const address = docker('port', panel, '3210/tcp');
  base = 'http://' + address.split('\n')[0];
  await ready(async () => assert.equal((await fetch(base + '/api/session')).status, 200));
  const login = await request('/login', 'POST', { password });
  cookie = login.response.headers.get('set-cookie').split(';')[0];
  assert.ok((await request('/overview')).value.instances.some((c) => c.id === id && c.writable));
  await request('/instances/' + id + '/diagnostics', 'POST');
  const before = (await request('/instances/' + id + '/config')).value;
  assert.ok(!JSON.stringify(before).includes('fixture-test-secret'));
  const body = { config: structuredClone(before.config), revision: before.revision };
  body.config.model.primary = 'fixture/new';
  assert.equal(
    (await request('/instances/' + id + '/preview', 'POST', body)).value.changes.length,
    1,
  );
  const key = { 'Idempotency-Key': 'smoke-config-' + suffix };
  await request('/instances/' + id + '/config', 'POST', body, key);
  assert.equal(
    (await request('/instances/' + id + '/config', 'POST', body, key)).value.replayed,
    true,
  );
  const backups = (await request('/instances/' + id + '/backups')).value.backups;
  assert.equal(backups.length, 1);
  const current = (await request('/instances/' + id + '/config')).value;
  await request('/instances/' + id + '/restore', 'POST', {
    backup: backups[0].id,
    revision: current.revision,
  });
  assert.deepEqual((await request('/instances/' + id + '/config')).value.config, before.config);
  const preview = (
    await request('/instances/' + id + '/clone-preview', 'POST', { name: cloneName })
  ).value;
  assert.equal(preview.files, 2);
  assert.equal(preview.redacted.length, 1);
  assert.equal(preview.skipped.length, 1);
  const copy = (
    await request(
      '/instances/' + id + '/clone',
      'POST',
      { name: cloneName, revision: preview.revision },
      { 'Idempotency-Key': 'clone-smoke-' + suffix },
    )
  ).value;
  cloneVolume = copy.volume;
  await ready(() => assert.equal(JSON.parse(docker('inspect', cloneName))[0].State.Running, true));
  const copied = (await request('/instances/' + copy.id + '/config')).value.config;
  assert.equal(copied.providers.fixture.apiKey, '');
  const memory = docker(
    'exec',
    cloneName,
    'node',
    '-e',
    "process.stdout.write(require('node:fs').readFileSync('/clawdeck/workspaces/default/MEMORY.md','utf8'))",
  );
  assert.match(memory, /Remember the project/);
  assert.ok(!memory.includes('fixture-test-secret') && !memory.includes('fixture-env-secret'));
  assert.ok(!docker('inspect', cloneName).includes('fixture-env-secret'));
  assert.deepEqual((await request('/instances/' + id + '/config')).value.config, before.config);
  assert.equal(
    (
      await request(
        '/instances/' + id + '/clone',
        'POST',
        { name: cloneName, revision: preview.revision },
        { 'Idempotency-Key': 'clone-smoke-' + suffix },
      )
    ).value.replayed,
    true,
  );
  await request('/instances/' + id + '/stop', 'POST');
  const stoppedResources = (await request('/instances/' + id + '/resources')).value;
  await request('/instances/' + id + '/resources', 'POST', {
    revision: stoppedResources.revision,
    memoryMiB: 512,
  });
  await request('/instances/' + id + '/start', 'POST');
  for (const target of [id, copy.id]) {
    const beforeUpdate = JSON.parse(docker('inspect', target))[0];
    const resources = (await request('/instances/' + target + '/resources')).value;
    const patch = { revision: resources.revision, cpus: 1, memoryMiB: 768, pids: 128 };
    await request('/instances/' + target + '/resources-preview', 'POST', patch);
    const headers = { 'Idempotency-Key': 'resources-' + target.slice(0, 12) + '-' + suffix };
    await request('/instances/' + target + '/resources', 'POST', patch, headers);
    assert.equal(
      (await request('/instances/' + target + '/resources', 'POST', patch, headers)).value.replayed,
      true,
    );
    const afterUpdate = JSON.parse(docker('inspect', target))[0];
    assert.equal(
      afterUpdate.State.StartedAt,
      beforeUpdate.State.StartedAt,
      'resource update must not restart the container',
    );
    assert.equal(afterUpdate.HostConfig.Memory, 768 * 1024 ** 2);
    assert.equal(afterUpdate.HostConfig.PidsLimit, 128);
    if (target === id) assert.equal(afterUpdate.HostConfig.CpuQuota, 100000);
    else assert.equal(afterUpdate.HostConfig.NanoCpus, 1e9);
  }
  const adminCookie = cookie;
  const ownerPassword = randomBytes(24).toString('hex');
  const owner = (
    await request(
      '/users',
      'POST',
      {
        username: 'fixture-owner',
        displayName: 'Fixture owner',
        password: ownerPassword,
        instanceIds: [id],
      },
      {},
      201,
    )
  ).value.user;
  cookie = '';
  const ownerLogin = await request('/login', 'POST', {
    username: owner.username,
    password: ownerPassword,
  });
  cookie = ownerLogin.response.headers.get('set-cookie').split(';')[0];
  assert.deepEqual(
    (await request('/overview')).value.instances.map((c) => c.id),
    [id],
  );
  await request('/instances/' + id + '/logs');
  await request('/instances/' + id + '/restart', 'POST');
  await request('/instances/' + id + '/config', 'GET', {}, {}, 403);
  await request('/instances/' + id + '/resources', 'GET', {}, {}, 403);
  await request('/instances/' + id + '/resources', 'POST', { cpus: 2 }, {}, 403);
  await request('/instances/' + id + '/resources-preview', 'POST', { cpus: 2 }, {}, 403);
  await request('/instances/' + copy.id + '/logs', 'GET', {}, {}, 403);
  await request('/users', 'GET', {}, {}, 403);
  await request(
    '/users/' + owner.id,
    'POST',
    { ...owner, enabled: false },
    { Cookie: adminCookie },
  );
  await request('/overview', 'GET', {}, {}, 401);
  console.log(
    'Docker fixture smoke passed: exec, validation, redaction, backup, clone, lifecycle, live/stopped resource updates, idempotency, owner assignment and access revocation.',
  );
} finally {
  for (const name of [panel, gateway, cloneName])
    try {
      docker('rm', '-f', name);
    } catch {}
  if (cloneVolume)
    try {
      docker('volume', 'rm', cloneVolume);
    } catch {}
  try {
    docker('image', 'rm', image);
  } catch {}
}
