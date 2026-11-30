// Small, bounded USTAR writer. No links, device entries or arbitrary archive paths.
export function cloneArchive(config, files) {
  const entries = new Map([
    ['.', { directory: true }],
    ['state', { directory: true }],
    ['workspaces', { directory: true }],
    ['workspaces/default', { directory: true }],
  ]);
  for (const agent of config.agents?.list || [])
    entries.set('workspaces/agent-' + agent.id, { directory: true });
  let total = 0;
  if (!Array.isArray(files) || files.length > 300) throw new Error('复制文件数量无效。');
  for (const file of files) {
    if (
      typeof file.path !== 'string' ||
      !file.path.startsWith('workspaces/') ||
      file.path.split('/').some((p) => !p || p === '.' || p === '..') ||
      /[\\\x00-\x1f]/.test(file.path) ||
      entries.has(file.path)
    )
      throw new Error('复制文件路径无效。');
    const data = Buffer.from(file.data, 'base64');
    total += data.length;
    if (data.length > 256 * 1024 || total > 2 * 1024 * 1024) throw new Error('复制文件过大。');
    const segments = file.path.split('/');
    for (let i = 1; i < segments.length; i++) {
      const parent = segments.slice(0, i).join('/');
      if (entries.has(parent) && !entries.get(parent).directory)
        throw new Error('复制文件路径冲突。');
      entries.set(parent, { directory: true });
    }
    entries.set(file.path, { data, executable: file.executable === true });
  }
  entries.set('state/openclaw.json', { data: Buffer.from(JSON.stringify(config, null, 2) + '\n') });
  const parts = [];
  for (const [name, item] of entries) {
    const header = Buffer.alloc(512);
    let base = name,
      prefix = '';
    if (Buffer.byteLength(base) > 100) {
      const split = name.lastIndexOf('/');
      prefix = name.slice(0, split);
      base = name.slice(split + 1);
    }
    if (Buffer.byteLength(base) > 100 || Buffer.byteLength(prefix) > 155)
      throw new Error('复制文件路径过长。');
    header.write(base, 0, 100);
    const octal = (value, at, length) =>
      header.write(value.toString(8).padStart(length - 1, '0') + '\0', at, length);
    octal(item.directory || item.executable ? 0o700 : 0o600, 100, 8);
    octal(1000, 108, 8);
    octal(1000, 116, 8);
    octal(item.data?.length || 0, 124, 12);
    octal(0, 136, 12);
    header.fill(32, 148, 156);
    header.write(item.directory ? '5' : '0', 156);
    header.write('ustar\0', 257);
    header.write('00', 263);
    header.write(prefix, 345, 155);
    const checksum = header.reduce((a, b) => a + b, 0);
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    parts.push(header);
    if (item.data) parts.push(item.data, Buffer.alloc((512 - (item.data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}
