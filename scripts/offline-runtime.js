import { demoData } from '../lib/demo.mjs';
import { redact, editable, applyEditable, configDiff } from '../lib/config-core.mjs';
import { cloneInput, cloneDemo } from '../lib/clone-config.mjs';
import { ownerInput, passwordInput } from '../lib/user-input.mjs';
import { authorizeInstance, requireAdmin, scopedOverview } from '../lib/access.mjs';
import {
  planResources,
  resourceVersion,
  demoResources,
  applyDemoResources,
} from '../lib/resources-core.mjs';
const requestId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
// This revision is for the in-memory demonstration only; production uses SHA-256.
const revision = (value) => {
  let hash = 2166136261;
  for (const c of JSON.stringify(value)) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return 'demo-' + (hash >>> 0).toString(16);
};
export function createDemoFetch() {
  const previewDB = demoData(),
    previewBackups = new Map(),
    previewOperations = [];
  const admin = {
    id: 'admin',
    username: 'admin',
    displayName: '管理员',
    role: 'admin',
    enabled: true,
  };
  const users = [];
  let user = admin;
  return async function demoFetch(url, options = {}) {
    const route = url.replace(/^\/api/, '');
    const respond = (data, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    const record = (c, action, message) => {
      const item = {
        id: requestId(),
        time: new Date().toISOString(),
        name: c.name,
        action,
        result: 'success',
        status: 'success',
        message,
        actor: user.username,
      };
      previewDB.events.unshift(item);
      previewOperations.unshift(item);
    };
    try {
      if (route === '/session') return respond({ authenticated: true, demo: true, user });
      if (route === '/demo/identity' && options.method === 'POST') {
        const { userId } = JSON.parse(options.body);
        const selected =
          userId === 'admin' ? admin : users.find((u) => u.id === userId && u.enabled);
        if (!selected) return respond({ error: '演示账号不可用。' }, 404);
        user = selected;
        return respond({ ok: true });
      }
      const userRoute = route.match(/^\/users(?:\/([a-f0-9]{32}))?$/);
      if (userRoute) {
        requireAdmin(user);
        if (options.method !== 'POST') return respond({ users });
        const input = JSON.parse(options.body);
        const fields = ownerInput(input);
        const old = userRoute[1] && users.find((u) => u.id === userRoute[1]);
        if (userRoute[1] && !old) return respond({ error: '负责人账号不存在。' }, 404);
        if (old && old.version !== input.version)
          return respond({ error: '账号已变化，请重新打开。' }, 409);
        if (users.some((u) => u.username === fields.username && u.id !== old?.id))
          return respond({ error: '用户名已存在。' }, 409);
        if (!old || input.password) passwordInput(input.password);
        if (
          fields.instanceIds.some(
            (id) => !previewDB.instances.some((c) => c.id === id && c.writable !== false),
          )
        )
          return respond({ error: '无效实例分配。' }, 400);
        if (!old && users.length >= 500) return respond({ error: '账号数量达到上限。' }, 409);
        const saved = { ...fields, id: old?.id || requestId(), version: (old?.version || 0) + 1 };
        if (old) users.splice(users.indexOf(old), 1, saved);
        else users.push(saved);
        record(saved, 'user-save', '演示负责人账号已保存（内存）；密码不保存');
        return respond({ user: saved }, old ? 200 : 201);
      }
      if (route === '/overview')
        return respond({
          ...scopedOverview(user, previewDB),
          user,
          events: user.role === 'admin' ? previewDB.events : [],
          operations: user.role === 'admin' ? previewOperations : [],
          demo: true,
          updatedAt: new Date().toISOString(),
        });
      const match = route.match(
        /^\/instances\/([\w-]+)\/(start|stop|restart|logs|config|validate|preview|backups|restore|diagnostics|clone-preview|clone|resources|resources-preview)$/,
      );
      if (!match) return respond({ error: '离线预览不支持此操作。' }, 404);
      const [, id, action] = match,
        c = previewDB.instances.find((c) => c.id === id);
      authorizeInstance(user, id, action);
      if (!c) return respond({ error: '演示实例不存在。' }, 404);
      if (action === 'resources' || action === 'resources-preview') {
        const snapshot = demoResources(c, previewDB.server);
        snapshot.revision = revision(resourceVersion(snapshot));
        if (options.method !== 'POST') return respond(snapshot);
        const input = JSON.parse(options.body);
        if (input.revision !== snapshot.revision)
          return respond({ error: '资源限制或容器状态已变化，请重新读取。' }, 409);
        const plan = planResources(snapshot, input);
        if (action === 'resources-preview')
          return respond({ ...plan, revision: snapshot.revision, demo: true });
        applyDemoResources(c, plan);
        const after = demoResources(c, previewDB.server);
        after.revision = revision(resourceVersion(after));
        record(
          c,
          action,
          plan.changes
            .map((v) => `${v.label}: ${v.before ?? '未限制'} → ${v.after ?? '未限制'}`)
            .join('；'),
        );
        return respond({ ok: true, ...plan, snapshot: after, demo: true });
      }
      if (action === 'logs')
        return respond({
          text:
            new Date().toISOString() +
            ' [DEMO] ' +
            c.container +
            '\n[info] offline preview · no real server connected',
          demo: true,
        });
      if (['start', 'stop', 'restart'].includes(action)) {
        c.state = action === 'stop' ? 'exited' : 'running';
        if (action !== 'stop') {
          c.health = 'healthy';
          c.startedAt = new Date().toISOString();
        } else {
          c.cpu = 0;
          c.memory = 0;
        }
        record(c, action, '演示容器操作完成');
        return respond({ ok: true });
      }
      if (c.state !== 'running') return respond({ error: '请先启动演示实例。' }, 409);
      const raw = previewDB.configs.get(id);
      if (action === 'clone-preview' || action === 'clone') {
        const input = JSON.parse(options.body);
        cloneInput(input);
        if (action === 'clone-preview')
          return respond({
            revision: revision(raw),
            files: 0,
            bytes: 0,
            skipped: [],
            redacted: [],
            image: c.image,
            demo: true,
          });
        if (input.revision !== revision(raw))
          return respond({ error: '源配置已变化，请重新预览。' }, 409);
        const result = cloneDemo(previewDB, c, input, requestId());
        record(c, action, '演示副本已创建，模型凭据已清空');
        return respond({ ok: true, ...result, demo: true });
      }
      if (action === 'diagnostics')
        return respond({
          ok: true,
          demo: true,
          checks: ['离线演示模拟检查'],
          note: '未连接 Docker，未执行原生校验。',
        });
      if (action === 'backups')
        return respond({
          backups: (previewBackups.get(id) || []).map(({ config, ...b }) => b),
          demo: true,
        });
      if (options.method !== 'POST')
        return respond({
          config: redact(editable(raw)),
          revision: revision(raw),
          path: '/home/user/.openclaw/openclaw.json',
          demo: true,
        });
      const input = JSON.parse(options.body);
      if (input.revision !== revision(raw))
        return respond({ error: '演示配置已变化，请重新读取。' }, 409);
      const old = input.backup
        ? (previewBackups.get(id) || []).find((b) => b.id === input.backup)
        : null;
      if (input.backup && !old) return respond({ error: '备份不存在' }, 404);
      const next = applyEditable(raw, old ? editable(old.config) : input.config);
      if (action === 'preview')
        return respond({ changes: configDiff(raw, next), revision: revision(raw), demo: true });
      const model = next.agents.defaults.model,
        primary = typeof model === 'string' ? model : model.primary;
      if (primary && !/^[^\s/]+\/\S+$/.test(primary))
        return respond({ error: '模型格式应为 provider/model。' }, 422);
      if (action === 'config' || action === 'restore') {
        const backups = previewBackups.get(id) || [];
        backups.unshift({
          id: requestId(),
          time: new Date().toISOString(),
          size: JSON.stringify(raw).length,
          config: structuredClone(raw),
        });
        previewBackups.set(id, backups.slice(0, 50));
        previewDB.configs.set(id, next);
        c.model = primary || '未设置';
        c.channels = Object.keys(next.channels || {});
        record(c, action, '演示配置已保存（内存）');
      }
      return respond({ ok: true, valid: true, revision: revision(next), demo: true });
    } catch (error) {
      return respond({ error: error.message }, error.status || 400);
    }
  };
}
