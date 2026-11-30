import { fail } from './http.mjs';
const USERNAME = /^[a-z][a-z0-9_-]{2,31}$/;
const CONTAINER = /^[a-zA-Z0-9_-]{1,64}$/;
export function passwordInput(value) {
  if (typeof value !== 'string' || value.length < 16 || value.length > 128)
    throw fail(400, '密码需要 16–128 个字符。');
  return value;
}
export function ownerInput(input) {
  if (input.role !== undefined && input.role !== 'owner') throw fail(400, '只能创建负责人角色。');
  if (
    typeof input.username !== 'string' ||
    !USERNAME.test(input.username) ||
    input.username === 'admin'
  )
    throw fail(
      400,
      '用户名需为 3–32 位小写字母、数字、短横线或下划线，以字母开头；admin 为保留名称。',
    );
  if (
    typeof input.displayName !== 'string' ||
    !input.displayName.trim() ||
    input.displayName.length > 60
  )
    throw fail(400, '请填写 1–60 个字符的姓名。');
  if (
    !Array.isArray(input.instanceIds) ||
    input.instanceIds.length > 500 ||
    input.instanceIds.some((id) => typeof id !== 'string' || !CONTAINER.test(id))
  )
    throw fail(400, '无效的实例分配列表。');
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean')
    throw fail(400, '无效账号状态。');
  return {
    username: input.username,
    displayName: input.displayName.trim(),
    role: 'owner',
    instanceIds: [...new Set(input.instanceIds)],
    enabled: input.enabled ?? true,
  };
}
