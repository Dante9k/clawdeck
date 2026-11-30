// Explicit transfer schema: credentials, references, headers and plugin settings never pass through.
const id = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const text = (v) => typeof v === 'string' && v.length <= 256 && !v.includes('${');
const model = (v) => {
  if (typeof v === 'string') return text(v) ? v : undefined;
  if (!v || typeof v !== 'object') return undefined;
  return {
    ...(text(v.primary) ? { primary: v.primary } : {}),
    ...(Array.isArray(v.fallbacks) ? { fallbacks: v.fallbacks.filter(text) } : {}),
  };
};
export function cloneConfig(source) {
  const providers = {};
  for (const [key, value] of Object.entries(source.models?.providers || {})) {
    if (!id.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key) || !value)
      continue;
    const p = { apiKey: '' };
    if (text(value.api)) p.api = value.api;
    if (typeof value.baseUrl === 'string' && value.baseUrl) {
      const url = new URL(value.baseUrl);
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        value.baseUrl.includes('${')
      )
        throw new Error('提供商地址包含凭据、参数或变量引用，请先改为不含凭据的 Base URL。');
      p.baseUrl = url.href;
    }
    p.models = (Array.isArray(value.models) ? value.models : [])
      .filter((m) => m && text(m.id))
      .map((m) => {
        const out = { id: m.id };
        if (text(m.name)) out.name = m.name;
        if (typeof m.reasoning === 'boolean') out.reasoning = m.reasoning;
        if (Array.isArray(m.input))
          out.input = m.input.filter((x) => ['text', 'image'].includes(x));
        for (const k of ['contextWindow', 'maxTokens'])
          if (Number.isFinite(m[k]) && m[k] > 0) out[k] = m[k];
        return out;
      });
    providers[key] = p;
  }
  const defaults = { workspace: '/clawdeck/workspaces/default' };
  const selected = model(source.agents?.defaults?.model);
  if (selected !== undefined) defaults.model = selected;
  const agents = { defaults };
  if (Array.isArray(source.agents?.list)) {
    const used = new Set();
    agents.list = source.agents.list.map((a) => {
      if (!id.test(a.id) || used.has(a.id))
        throw new Error('Agent ID 无效或重复，无法安全复制工作区。');
      used.add(a.id);
      const next = { id: a.id, workspace: '/clawdeck/workspaces/agent-' + a.id };
      if (text(a.name)) next.name = a.name;
      if (typeof a.default === 'boolean') next.default = a.default;
      const selected = model(a.model);
      if (selected !== undefined) next.model = selected;
      return next;
    });
  }
  return { agents, models: { mode: 'replace', providers }, channels: {} };
}
export function cloneInput(input) {
  if (
    !input ||
    typeof input.name !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(input.name)
  )
    throw Object.assign(
      new Error('容器名称须为 1–63 位字母、数字、点、短横线或下划线，以字母或数字开头。'),
      { status: 400 },
    );
  const port = input.port ?? 0;
  if (!Number.isInteger(port) || (port !== 0 && (port < 1024 || port > 65535)))
    throw Object.assign(new Error('端口须为 1024–65535，或 0（自动分配）。'), { status: 400 });
  return { name: input.name, port };
}
export function cloneDemo(db, source, input, newId) {
  const { name, port } = cloneInput(input);
  if (db.instances.some((c) => c.container === name))
    throw Object.assign(new Error('容器名称已存在。'), { status: 409 });
  const config = cloneConfig(db.configs.get(source.id));
  const copy = {
    ...structuredClone(source),
    id: newId,
    name,
    container: name,
    project: 'ClawDeck',
    description: '配置与工作区副本 · 请配置独立模型密钥',
    channels: [],
    cpu: 0,
    memory: 0,
    health: 'none',
    url: null,
    writable: true,
    ports: port ? [{ private: 18789, public: port, ip: '127.0.0.1' }] : [],
    startedAt: new Date().toISOString(),
  };
  db.configs.set(newId, config);
  db.instances.push(copy);
  return {
    id: newId,
    name,
    files: 0,
    warning: '演示复制仅在内存中模拟；请为副本填写模型 API Key 和独立渠道。',
  };
}
