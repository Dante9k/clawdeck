import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdir, lstat, readFile, open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fail } from './http.mjs';
import { passwordInput, ownerInput } from './user-input.mjs';
export { ownerInput } from './user-input.mjs';
const scrypt = promisify(scryptCallback);
const ID = /^[a-f0-9]{32}$/;
export const administrator = Object.freeze({
  id: 'admin',
  username: 'admin',
  displayName: '管理员',
  role: 'admin',
  version: 1,
  enabled: true,
  instanceIds: [],
});
export const publicUser = ({ hash, salt, ...user }) => structuredClone(user);
async function digest(password) {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: (await scrypt(passwordInput(password), salt, 32)).toString('hex') };
}

/** One panel process owns this local store. Never persist plaintext passwords. */
export class Users {
  constructor(directory) {
    this.file = directory ? path.join(directory, 'users.json') : null;
    this.users = [];
    this.queue = Promise.resolve();
    this.verifications = 0;
  }
  async init(password) {
    this.admin = {
      ...administrator,
      ...(await digest(password || randomBytes(32).toString('hex'))),
    };
    if (!this.file) return;
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    let value;
    try {
      const stat = await lstat(this.file);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error('Unsafe user store');
      value = JSON.parse(await readFile(this.file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw new Error('用户数据库无法读取，请检查数据卷；不会自动清空账号。');
    }
    try {
      if (value.schema !== 1 || !Array.isArray(value.users) || value.users.length > 500)
        throw new Error();
      const names = new Set(),
        ids = new Set();
      for (const user of value.users) {
        ownerInput(user);
        if (user.role !== 'owner' || typeof user.enabled !== 'boolean') throw new Error();
        if (
          !ID.test(user.id) ||
          names.has(user.username) ||
          ids.has(user.id) ||
          !Number.isSafeInteger(user.version) ||
          user.version < 1 ||
          !/^[a-f0-9]{32}$/.test(user.salt) ||
          !/^[a-f0-9]{64}$/.test(user.hash)
        )
          throw new Error();
        names.add(user.username);
        ids.add(user.id);
      }
    } catch {
      throw new Error('用户数据库格式不正确，请检查数据卷。');
    }
    this.users = value.users;
  }
  get(id) {
    return id === 'admin' ? this.admin : this.users.find((u) => u.id === id);
  }
  list() {
    return this.users.map(publicUser);
  }
  async authenticate(username, password) {
    if (
      typeof password !== 'string' ||
      password.length > 128 ||
      typeof username !== 'string' ||
      username.length > 32
    )
      return null;
    if (this.verifications >= 4) throw fail(429, '登录繁忙，请稍后重试。');
    this.verifications++;
    try {
      const user =
        username === 'admin' ? this.admin : this.users.find((u) => u.username === username);
      // Unknown and disabled users do the same password work as existing accounts.
      const target = user || this.admin;
      const hash = await scrypt(password, target.salt, 32);
      if (!timingSafeEqual(hash, Buffer.from(target.hash, 'hex')) || !user?.enabled) return null;
      // A concurrent reset/disable must not resurrect an old authentication result.
      if (this.get(user.id)?.version !== user.version) return null;
      return publicUser(user);
    } finally {
      this.verifications--;
    }
  }
  transaction(change) {
    const pending = this.queue.then(async () => {
      const next = structuredClone(this.users);
      const user = await change(next);
      if (this.file) {
        const temp = `${this.file}.${randomBytes(8).toString('hex')}.tmp`;
        try {
          const handle = await open(temp, 'wx', 0o600);
          try {
            await handle.writeFile(JSON.stringify({ schema: 1, users: next }));
            await handle.sync();
          } finally {
            await handle.close();
          }
          await rename(temp, this.file);
        } finally {
          await unlink(temp).catch((error) => {
            if (error.code !== 'ENOENT') throw error;
          });
        }
      }
      this.users = next;
      return publicUser(user);
    });
    this.queue = pending.catch(() => {});
    return pending;
  }
  save(input, id) {
    const fields = ownerInput(input);
    return this.transaction(async (next) => {
      const existing = id ? next.find((u) => u.id === id) : null;
      if (id && !existing) throw fail(404, '负责人账号不存在。');
      if (existing && input.version !== existing.version)
        throw fail(409, '账号已变化，请重新打开后修改。');
      if (next.some((u) => u.username === fields.username && u.id !== id))
        throw fail(409, '用户名已存在。');
      if (!existing && next.length >= 500) throw fail(409, '负责人账号数量已达到 500。');
      const credentials = !existing || input.password ? await digest(input.password) : {};
      const user = {
        ...(existing || {
          id: randomBytes(16).toString('hex'),
          createdAt: new Date().toISOString(),
        }),
        ...fields,
        ...credentials,
        version: (existing?.version || 0) + 1,
      };
      if (existing) next.splice(next.indexOf(existing), 1, user);
      else next.push(user);
      return user;
    });
  }
  changePassword(id, version, password) {
    return this.transaction(async (next) => {
      const user = next.find((u) => u.id === id);
      if (!user || !user.enabled || user.version !== version)
        throw fail(401, '会话已失效，请重新登录。');
      Object.assign(user, await digest(password), { version: user.version + 1 });
      return user;
    });
  }
}
