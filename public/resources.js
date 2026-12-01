/** Resource forms survive the dashboard's periodic refresh. */
export function resourceUI({ esc, api, post, state, refresh, toast, requestId }) {
  const value = (v) => (v == null ? '未限制' : String(Math.round(v * 100) / 100));
  function summary(c) {
    const limits = c.resourceLimits;
    return limits
      ? `CPU ${value(limits.cpus)} 核 · 内存 ${value(limits.memoryMiB)} MiB · 进程 ${value(limits.pids)}`
      : '资源上限尚未读取';
  }
  async function open(c) {
    if (!c || state.data?.user?.role !== 'admin' || state.busy) return;
    const identity = state.data.user.id;
    const modal = document.createElement('div');
    modal.className = 'backdrop modal-backdrop';
    modal.innerHTML = `<section class="modal resource-modal" role="dialog" aria-modal="true" aria-labelledby="resource-heading"><h2 id="resource-heading">调整资源 · ${esc(c.name)}</h2><div data-content aria-live="polite">正在读取当前资源限制…</div><p class="form-error" role="alert"></p><div class="actions"><button type="button" class="button" data-close>关闭</button></div></section>`;
    document.body.append(modal);
    const content = modal.querySelector('[data-content]');
    const errorBox = modal.querySelector('.form-error');
    const close = modal.querySelector('[data-close]');
    close.onclick = () => modal.remove();
    close.focus();
    const current = () =>
      modal.isConnected && state.data?.user?.id === identity && state.data?.user?.role === 'admin';
    const report = (plan) =>
      `<div class="resource-changes">${plan.changes.map((v) => `<div class="details-row"><span>${esc(v.label)}</span><strong>${esc(value(v.before))} → ${esc(value(v.after))}</strong></div>`).join('')}</div>${plan.warnings.map((w) => `<p class="notice">${esc(w)}</p>`).join('')}<details><summary>Compose 服务配置片段</summary><p>合并到原服务下；如已有 deploy.resources.limits，也要保持对应值一致。</p><pre class="resource-yaml">${esc(plan.composeSnippet)}</pre></details>`;
    try {
      const snapshot = await api(`/instances/${c.id}/resources`);
      if (!current()) return;
      const { limits, usage, supported, host } = snapshot;
      content.innerHTML = `<p>逐实例设置资源上限。当前容器可用的项目如下，留空保留现值。</p><p class="muted">${snapshot.compose.project ? `Compose：${esc(snapshot.compose.project)} / ${esc(snapshot.compose.service)}` : '独立容器'} · ${esc(snapshot.state)}</p><div class="resource-current"><span>CPU 上限 <strong>${esc(value(limits.cpus))} 核</strong></span><span>内存上限 <strong>${esc(value(limits.memoryMiB))} MiB</strong></span><span>进程 / 线程上限 <strong>${esc(value(limits.pids))}</strong></span></div><p class="muted">当前内存（含缓存）：${usage.memoryMiB === null ? '读取失败' : Math.ceil(usage.memoryMiB) + ' MiB'}；进程 / 线程：${usage.pids ?? '读取失败'}。宿主机：${host.cpus} 核 / ${host.memoryMiB} MiB。</p>${!supported.linux ? '<p class="notice">仅支持 Linux Docker Engine。</p>' : ''}<form><div class="resource-fields">${[
        ['cpus', 'CPU 上限（核）', '0.1', host.cpus, '0.01', supported.cpu, '例如 1.5'],
        ['memoryMiB', '内存上限（MiB）', '64', host.memoryMiB, '1', supported.memory, '例如 2048'],
        ['pids', '进程 / 线程数上限', '32', '65536', '1', supported.pids, '例如 256'],
      ]
        .map(
          ([name, label, min, max, step, enabled, placeholder]) =>
            `<label class="field"><span>${label}</span><input type="number" name="${name}" min="${min}" max="${max}" step="${step}" placeholder="${placeholder}" ${enabled && supported.linux ? '' : 'disabled'}><small>${enabled ? '留空保留；本版不支持解除上限。' : '宿主机不支持此项。'}</small></label>`,
        )
        .join(
          '',
        )}</div><div data-report aria-live="polite"></div><div class="actions"><button class="button primary" type="submit">预览变更</button></div></form>`;
      const form = content.querySelector('form');
      const output = form.querySelector('[data-report]');
      const submit = form.querySelector('[type=submit]');
      let plan = null,
        payload = null,
        key = null;
      form.oninput = () => {
        plan = null;
        payload = null;
        key = null;
        output.innerHTML = '';
        errorBox.textContent = '';
        submit.textContent = '预览变更';
      };
      form.onsubmit = async (event) => {
        event.preventDefault();
        if (modal.dataset.pending === 'true' || !current()) return;
        const applying = !!plan;
        const input = { revision: snapshot.revision };
        for (const [name, raw] of new FormData(form)) if (raw.trim()) input[name] = Number(raw);
        modal.dataset.pending = 'true';
        state.busy = true;
        form.querySelectorAll('input:not(:disabled)').forEach((el) => {
          el.dataset.editable = 'true';
          el.disabled = true;
        });
        submit.disabled = true;
        close.disabled = true;
        errorBox.textContent = '';
        submit.textContent = applying ? '正在应用…' : '正在检查…';
        let terminal = false;
        try {
          if (!applying) {
            plan = await post(`/instances/${c.id}/resources-preview`, input);
            if (!current()) return;
            payload = input;
            key = requestId();
            output.innerHTML = report(plan);
            submit.textContent = '确认应用资源限制';
          } else {
            const result = await api(`/instances/${c.id}/resources`, {
              method: 'POST',
              headers: { 'Idempotency-Key': key },
              body: JSON.stringify(payload),
            });
            if (!current()) return;
            terminal = true;
            output.innerHTML = `<p class="notice">资源限制已更新并由 Docker 配置回读确认。${result.demo ? '当前为演示数据。' : ''}</p>${report(result)}`;
            if (result.warning) errorBox.textContent = result.warning;
            submit.textContent = '已应用';
            await refresh();
            toast('资源限制已更新');
          }
        } catch (error) {
          if (!current()) return;
          errorBox.textContent =
            error.message + (applying ? ' 请关闭后重新读取实际限制，再决定下一步。' : '');
          // A lost response may follow a successful update. Never offer a blind retry.
          terminal = applying;
          plan = null;
          payload = null;
          submit.textContent = applying ? '请重新读取' : '预览变更';
        } finally {
          state.busy = false;
          modal.dataset.pending = 'false';
          close.disabled = false;
          submit.disabled = terminal;
          if (!terminal)
            form.querySelectorAll('[data-editable]').forEach((el) => {
              el.disabled = false;
              delete el.dataset.editable;
            });
        }
      };
      form.querySelector('input:not(:disabled)')?.focus();
    } catch (error) {
      if (current()) {
        content.textContent = '无法读取资源限制。';
        errorBox.textContent = error.message;
      }
    }
  }
  return { open, summary };
}
