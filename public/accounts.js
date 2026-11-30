/** Account forms stay outside the periodically refreshed dashboard. */
export function accountUI({ esc, icon, api, post, state, refresh, toast, login, resetView }) {
  const names = (ids) =>
    ids
      .map(
        (id) =>
          state.data.instances.find((c) => c.id === id)?.name || `${id.slice(0, 12)}（已失效）`,
      )
      .join('、');
  function markup() {
    return `<section class="panel"><div class="section-heading"><h2>负责人账号</h2><button class="button primary" data-action="create-user">${icon('plus')}创建负责人</button></div><p>负责人仅能查看被分配实例的状态、日志，以及启动、停止和重启。配置、模型密钥、复制和用户管理仅限管理员。</p><p class="muted">账号变更会使该用户的现有会话失效。容器重建后需要重新分配。</p>${(state.users || []).map((u) => `<article class="user-row"><div><strong>${esc(u.displayName)}</strong> <span class="mono">${esc(u.username)}</span> <span class="badge ${u.enabled ? 'good' : 'gray'}">${u.enabled ? '已启用' : '已停用'}</span><p>${esc(names(u.instanceIds) || '尚未分配实例')}</p></div><div class="actions">${state.demo && u.enabled ? `<button class="button small" data-preview-user="${esc(u.id)}">预览负责人视角</button>` : ''}<button class="button small" data-edit-user="${esc(u.id)}">管理账号</button></div></article>`).join('') || '<div class="empty">尚无负责人账号。创建后分配需要管理的龙虾。</div>'}</section>`;
  }
  function edit(id) {
    const user = id ? state.users.find((u) => u.id === id) : null;
    if (id && !user) return;
    const modal = document.createElement('div');
    modal.className = 'backdrop modal-backdrop';
    const available = state.data.instances.filter((c) => c.writable !== false);
    const missing =
      user?.instanceIds.filter((id) => !available.some((c) => c.id === id)).length || 0;
    modal.innerHTML = `<form class="modal account-modal" role="dialog" aria-modal="true" aria-labelledby="account-heading"><h2 id="account-heading">${user ? '管理负责人' : '创建负责人'}</h2><p>仅授予实例运行管理权限。${state.demo ? '演示数据仅保存在当前预览内，请勿填写真实密码。' : '请通过可信渠道将初始密码交给本人；本人登录后可修改密码。'}</p><label class="field"><span>姓名</span><input name="displayName" maxlength="60" required value="${esc(user?.displayName || '')}" autocomplete="off"></label><label class="field"><span>登录用户名</span><input name="username" pattern="[a-z]([a-z0-9_]|-){2,31}" minlength="3" maxlength="32" required value="${esc(user?.username || '')}" autocomplete="off"><small>3–32 位，以小写字母开头，可含数字、短横线和下划线。</small></label><label class="field"><span>${user ? '重置密码（留空保留）' : '初始密码'}</span><input name="password" type="password" minlength="16" maxlength="128" ${user ? '' : 'required'} autocomplete="new-password"><small>16–128 个字符。密码不会再次显示。</small></label><label class="account-option"><input name="enabled" type="checkbox" ${user?.enabled !== false ? 'checked' : ''}>启用账号</label><fieldset class="assignment-list"><legend>分配实例</legend>${available.map((c) => `<label class="account-option"><input type="checkbox" name="instanceIds" value="${esc(c.id)}" ${user?.instanceIds.includes(c.id) ? 'checked' : ''}>${esc(c.name)} <small class="mono">${esc(c.id.slice(0, 12))}</small></label>`).join('') || '<p>暂无已接入实例。账号可先创建，由管理员接入后再分配。</p>'}</fieldset>${missing ? `<p class="notice">${missing} 个旧实例已失效，保存时会移除旧分配。</p>` : ''}<p class="form-error" role="alert"></p><div class="actions"><button type="button" class="button" data-cancel>取消</button><button type="submit" class="button primary">${user ? '保存账号' : '创建负责人'}</button></div></form>`;
    document.body.append(modal);
    modal.querySelector('[data-cancel]').onclick = () => modal.remove();
    modal.querySelector('input').focus();
    modal.querySelector('form').onsubmit = async (event) => {
      event.preventDefault();
      if (modal.dataset.pending === 'true') return;
      const form = new FormData(event.target);
      const input = {
        username: form.get('username'),
        displayName: form.get('displayName'),
        password: form.get('password'),
        enabled: form.has('enabled'),
        instanceIds: form.getAll('instanceIds'),
        ...(user ? { version: user.version } : {}),
      };
      modal.dataset.pending = 'true';
      modal.querySelectorAll('button').forEach((b) => (b.disabled = true));
      try {
        const result = await post('/users' + (user ? '/' + user.id : ''), input);
        modal.remove();
        await refresh();
        toast(result.warning || (user ? '负责人已更新，旧会话已失效' : '负责人账号已创建'));
      } catch (error) {
        modal.querySelector('.form-error').textContent = error.message;
      } finally {
        modal.dataset.pending = 'false';
        modal.querySelectorAll('button').forEach((b) => (b.disabled = false));
      }
    };
  }
  async function preview(userId) {
    try {
      await post('/demo/identity', { userId });
      resetView();
      await refresh();
    } catch (error) {
      toast(error.message);
    }
  }
  function password() {
    const modal = document.createElement('div');
    modal.className = 'backdrop modal-backdrop';
    modal.innerHTML =
      '<form class="modal" role="dialog" aria-modal="true" aria-labelledby="password-heading"><h2 id="password-heading">修改我的密码</h2><label class="field"><span>当前密码</span><input type="password" name="currentPassword" required maxlength="128" autocomplete="current-password"></label><label class="field"><span>新密码</span><input type="password" name="password" required minlength="16" maxlength="128" autocomplete="new-password"></label><label class="field"><span>确认新密码</span><input type="password" name="confirmPassword" required minlength="16" maxlength="128" autocomplete="new-password"></label><p class="form-error" role="alert"></p><div class="actions"><button type="button" class="button" data-cancel>取消</button><button class="button primary" type="submit">保存并重新登录</button></div></form>';
    document.body.append(modal);
    modal.querySelector('[data-cancel]').onclick = () => modal.remove();
    modal.querySelector('input').focus();
    modal.querySelector('form').onsubmit = async (event) => {
      event.preventDefault();
      if (modal.dataset.pending === 'true') return;
      const form = new FormData(event.target);
      if (form.get('password') !== form.get('confirmPassword')) {
        modal.querySelector('.form-error').textContent = '两次输入的新密码不一致。';
        return;
      }
      modal.dataset.pending = 'true';
      modal.querySelectorAll('button').forEach((b) => (b.disabled = true));
      try {
        await api('/me/password', {
          method: 'POST',
          body: JSON.stringify({
            currentPassword: form.get('currentPassword'),
            password: form.get('password'),
          }),
        });
        modal.remove();
        login();
        toast('密码已修改，请重新登录');
      } catch (error) {
        modal.querySelector('.form-error').textContent = error.message;
      } finally {
        modal.dataset.pending = 'false';
        modal.querySelectorAll('button').forEach((b) => (b.disabled = false));
      }
    };
  }
  return { markup, edit, preview, password };
}
