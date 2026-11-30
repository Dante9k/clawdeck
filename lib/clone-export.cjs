// Fixed read-only helper. Only UTF-8 workspace files are exported; no state archive is made.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const readline = require('node:readline');
function run(input) {
  const config = input.config;
  const state = process.env.OPENCLAW_STATE_DIR || path.join(os.homedir(), '.openclaw');
  const secrets = new Set();
  function collect(value, sensitive = false) {
    if (typeof value === 'string' && sensitive && value.length >= 4) secrets.add(value);
    else if (Array.isArray(value)) value.forEach((v) => collect(v, sensitive));
    else if (value && typeof value === 'object')
      for (const [k, v] of Object.entries(value))
        collect(
          v,
          sensitive ||
            /key|token|secret|password|credential|authorization|headers|env|^access$|^refresh$/i.test(
              k,
            ),
        );
  }
  collect(config);
  collect(process.env);
  // Per-agent login profiles may contain credentials absent from openclaw.json.
  const agentDirs = new Set([path.join(state, 'agents/main/agent')]);
  for (const a of config.agents?.list || [])
    agentDirs.add(a.agentDir || path.join(state, 'agents', a.id, 'agent'));
  const agentsRoot = path.join(state, 'agents');
  if (fs.existsSync(agentsRoot) && !fs.lstatSync(agentsRoot).isSymbolicLink())
    for (const entry of fs.readdirSync(agentsRoot).slice(0, 100))
      agentDirs.add(path.join(agentsRoot, entry, 'agent'));
  for (const dir of agentDirs)
    for (const name of ['auth-profiles.json', 'auth.json']) {
      const file = path.join(dir, name);
      if (!fs.existsSync(file)) continue;
      const info = fs.lstatSync(file);
      if (info.isSymbolicLink() || !info.isFile() || info.size > 1024 * 1024)
        throw new Error('认证资料无法安全检查，复制已停止。');
      try {
        collect(JSON.parse(fs.readFileSync(file, 'utf8')));
      } catch {
        throw new Error('认证资料无法解析，复制已停止。');
      }
    }
  const roots = [
    {
      source: config.agents?.defaults?.workspace || path.join(state, 'workspace'),
      target: 'workspaces/default',
    },
  ];
  for (const a of config.agents?.list || []) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(a.id)) throw new Error('Agent ID 无效。');
    roots.push({
      source: a.workspace || (a.default ? roots[0].source : path.join(state, 'workspace-' + a.id)),
      target: 'workspaces/agent-' + a.id,
    });
  }
  const files = [],
    skipped = [],
    redacted = [];
  let bytes = 0,
    visited = 0;
  const excluded =
    /(?:^\.env(?:\.|$)|^\.git$|^node_modules$|^\.ssh$|^\.openclaw$|^\.aws$|^\.config$|auth|credential|secret|token|\.pem$|\.key$|\.p12$|\.sqlite(?:3)?$|\.db$|\.bak$|backup)/i;
  const knownSecrets = [...secrets]
    .flatMap((value) => [value, encodeURIComponent(value), Buffer.from(value).toString('base64')])
    .sort((a, b) => b.length - a.length);
  function scrub(value) {
    for (const secret of knownSecrets) value = value.split(secret).join('[CREDENTIAL REMOVED]');
    return value
      .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{20,})\b/g, '[CREDENTIAL REMOVED]')
      .replace(
        /((?:api[_-]?key|access[_-]?token|authorization|client[_-]?secret|password)["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[^\s,"'\}\]]+/gi,
        '$1[CREDENTIAL REMOVED]',
      );
  }
  function walk(root, relative, destination) {
    if (++visited > 2000) throw new Error('工作区超过 2000 个条目，复制已停止；请先整理工作区。');
    const full = path.join(root, relative),
      target = destination + (relative ? '/' + relative.split(path.sep).join('/') : '');
    if (scrub(target) !== target) {
      skipped.push('[已隐藏含凭据的文件名]');
      return;
    }
    const info = fs.lstatSync(full);
    if (info.isSymbolicLink() || (relative && excluded.test(path.basename(relative)))) {
      skipped.push(target);
      return;
    }
    if (info.isDirectory()) {
      for (const name of fs.readdirSync(full).sort())
        walk(root, path.join(relative, name), destination);
      return;
    }
    if (!info.isFile() || info.nlink > 1 || info.size > 256 * 1024) {
      skipped.push(target);
      return;
    }
    const fd = fs.openSync(full, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    let data;
    try {
      const opened = fs.fstatSync(fd);
      if (
        opened.ino !== info.ino ||
        opened.dev !== info.dev ||
        opened.size > 256 * 1024 ||
        !opened.isFile()
      )
        throw new Error('复制期间工作区发生变化，请重试预览。');
      data = fs.readFileSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    let value;
    try {
      value = new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      skipped.push(target);
      return;
    }
    if (value.includes('\0') || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value)) {
      skipped.push(target);
      return;
    }
    const original = value;
    value = scrub(value);
    if (value !== original) redacted.push(target);
    const content = Buffer.from(value);
    bytes += content.length;
    if (files.length >= 300 || bytes > 2 * 1024 * 1024)
      throw new Error('可复制文件超过 300 个或 2 MB，请先整理工作区。');
    files.push({
      path: target,
      data: content.toString('base64'),
      executable: !!(info.mode & 0o111),
    });
  }
  for (const root of roots) {
    let source = root.source;
    if (source.startsWith('~/')) source = path.join(os.homedir(), source.slice(2));
    if (
      !path.isAbsolute(source) ||
      path.resolve(source) === path.parse(source).root ||
      path.resolve(source) === os.homedir()
    )
      throw new Error('工作区须为独立的绝对路径目录。');
    if (!fs.existsSync(source)) {
      skipped.push(root.target + '（源目录不存在）');
      continue;
    }
    // Reject symlinks in every ancestor, not only the final entry.
    let cursor = path.resolve(source);
    while (cursor !== path.dirname(cursor)) {
      if (fs.lstatSync(cursor).isSymbolicLink())
        throw new Error('工作区路径含符号链接，复制已停止。');
      cursor = path.dirname(cursor);
    }
    walk(source, '', root.target);
  }
  return {
    files,
    skipped,
    redacted,
    bytes,
    digest: crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex'),
  };
}
const reader = readline.createInterface({ input: process.stdin });
reader.once('line', (line) => {
  reader.close();
  process.stdin.destroy();
  let output;
  try {
    output = { ok: true, ...run(JSON.parse(line)) };
  } catch {
    output = {
      ok: false,
      error: '无法安全导出工作区：请检查大小、读取权限、认证资料和符号链接。',
      status: 422,
    };
    process.exitCode = 1;
  }
  process.stdout.write('CLAWDECK:' + JSON.stringify(output) + '\n');
});
