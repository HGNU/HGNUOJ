import { NamedPage } from 'vj/misc/Page';

export default new NamedPage('manage_student_import', () => {
  const root = document.getElementById('student-import');
  if (!root || root.dataset.bound) return;
  root.dataset.bound = '1';
  const fields = ['realname', 'classname', 'stuid', 'username', 'qq', 'password', 'gender'];
  const labels = { realname: '姓名', classname: '班级', stuid: '学号', username: '用户名', qq: 'QQ号', password: '密码', gender: '性别' };
  const placeholders = {
    realname: '张三',
    classname: '软工2601',
    stuid: '2026310000001',
    username: 'student01',
    qq: '123456789',
    password: '留空自动生成',
    gender: '男 / 女',
  };
  const rows = new Map();
  const created = new Map();
  let nextId = 1;
  let busy = false;
  let prepared = null;
  let shown = false;
  let downloaded = true;
  let importUncertain = false;
  const one = (selector) => root.querySelector(selector);
  const error = (message, target = one('[data-error]')) => {
    target.textContent = message;
    target.hidden = !message;
  };
  const element = (tag, text, cls) => {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  };
  function updateCount() {
    let position = 0;
    for (const row of rows.values()) {
      position++;
      if (row.position === position) continue;
      row.position = position;
      row.number.textContent = String(position);
      for (const field of fields) row.inputs[field].setAttribute('aria-label', `第 ${position} 行${labels[field]}`);
      row.random.setAttribute('aria-label', `第 ${position} 行随机密码`);
      row.remove.setAttribute('aria-label', `删除第 ${position} 行`);
    }
    const count = [...rows.values()].filter((row) => fields.some((field) => field !== 'password' && row[field])).length;
    one('[data-row-count]').textContent = `${count} 名学生`;
  }
  async function request(action, body = {}) {
    const form = body instanceof FormData;
    if (form) {
      body.set('action', action);
      body.set('csrf', root.dataset.csrf);
    }
    const response = await fetch(location.pathname, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(!form ? { 'Content-Type': 'application/json' } : {}) },
      body: form ? body : JSON.stringify({ ...body, action, csrf: root.dataset.csrf }),
    });
    if (action === 'export' && response.ok && response.headers.get('content-type')?.includes('spreadsheetml')) return response.blob();
    const result = await response.json();
    if (!response.ok || result.error || result.url) {
      const reason = result.error?.params?.filter(Boolean).join(' ') || result.error?.message || result.message;
      throw new Error(reason || '操作未完成，请刷新页面后重试');
    }
    return result;
  }
  async function working(callback, target) {
    if (busy) return;
    busy = true;
    error('', target);
    const oldHint = one('[data-submit-hint]').textContent;
    one('[data-submit-hint]').textContent = '正在处理，请稍候…';
    const controls = [...root.querySelectorAll('button,input,textarea')];
    const disabled = new Set(controls.filter((control) => control.disabled));
    controls.forEach((control) => {
      control.disabled = true;
    });
    root.setAttribute('aria-busy', 'true');
    try {
      await callback();
    } catch (e) {
      error(e.message || '操作失败，请重试', target);
    } finally {
      busy = false;
      root.removeAttribute('aria-busy');
      controls.forEach((control) => {
        control.disabled = disabled.has(control) || !!control.closest('[data-created="1"]');
      });
      one('[data-import]').disabled = !prepared?.length;
      one('[data-export]').disabled = !created.size;
      if (one('[data-submit-hint]').textContent === '正在处理，请稍候…') one('[data-submit-hint]').textContent = oldHint;
    }
  }
  function updateAvatar(row) {
    const qq = /^[1-9]\d{4,19}$/.test(row.qq.trim()) ? row.qq.trim() : '';
    row.emailNote.textContent = qq ? `${qq}@qq.com` : '';
    row.emailNote.title = row.emailNote.textContent;
    row.emailNote.hidden = !qq;
    const src = row.created ? row.avatarUrl : (qq ? `https://q1.qlogo.cn/g?b=qq&nk=${qq}&s=160` : '');
    row.avatar.hidden = !src;
    row.avatarPlaceholder.hidden = !!src;
    if (src) row.avatar.src = src;
    else row.avatar.removeAttribute('src');
  }
  function feedback(row, issues = [], status = '', warnings = []) {
    row.issues = issues;
    row.status.replaceChildren();
    row.messages.replaceChildren();
    row.node.classList.toggle('student-import-row-error', !!issues.length);
    for (const field of fields) {
      row.inputs[field].removeAttribute('aria-invalid');
      row.inputs[field].removeAttribute('aria-describedby');
      row.errors[field].replaceChildren();
      row.errors[field].hidden = true;
    }
    for (const issue of issues) {
      if (fields.includes(issue.field)) {
        const message = row.errors[issue.field];
        message.append(element('span', issue.message));
        message.hidden = false;
        row.inputs[issue.field].setAttribute('aria-invalid', 'true');
        row.inputs[issue.field].setAttribute('aria-describedby', message.id);
      } else row.messages.append(element('span', issue.message));
    }
    warnings.forEach((message) => row.messages.append(element('span', message)));
    row.messages.hidden = !row.messages.children.length;
    if (issues.length || warnings.length) {
      const mark = element('span', '!', `student-import-status-mark ${issues.length ? 'error' : 'warning'}`);
      mark.setAttribute('role', 'img');
      mark.setAttribute('aria-label', issues.length ? '需修正' : '已创建，有提醒');
      mark.title = [...issues.map((issue) => issue.message), ...warnings].join('\n');
      row.status.append(mark);
    } else if (status === 'ready' || status === 'created') {
      const mark = element('span', undefined, `student-import-status-mark student-import-row-${status}`);
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M5 12l4 4L19 6');
      svg.append(path);
      mark.append(svg);
      mark.setAttribute('role', 'img');
      mark.setAttribute('aria-label', status === 'created' ? '已创建' : '校验通过');
      mark.title = status === 'created' ? '已创建' : '校验通过';
      row.status.append(mark);
    }
  }
  function invalidate() {
    prepared = null;
    one('[data-import]').disabled = true;
    one('[data-import]').textContent = '确认导入';
    one('[data-result]').hidden = true;
    for (const row of rows.values()) if (!row.created) feedback(row);
    one('[data-submit-hint]').textContent = '信息已修改，请重新预览校验。';
    one('[data-step="preview"]').classList.remove('active');
    one('[data-step="done"]').classList.remove('active');
    updateCount();
  }
  function addRow(values = {}) {
    const row = { ...Object.fromEntries(fields.map((field) => [field, values[field] || ''])), key: String(nextId++) };
    const tr = element('tr');
    tr.dataset.key = row.key;
    tr.dataset.studentRow = '';
    const index = element('td', undefined, 'student-import-index');
    row.number = element('span', '', 'student-import-number');
    index.append(row.number);
    const avatarCell = element('td', undefined, 'student-import-portrait');
    const portrait = element('div', undefined, 'student-import-avatar');
    const avatarImage = element('img');
    avatarImage.alt = '学生头像预览';
    avatarImage.referrerPolicy = 'no-referrer';
    const placeholder = element('span', undefined, 'icon icon-user');
    avatarImage.addEventListener('error', () => {
      avatarImage.hidden = true;
      placeholder.hidden = false;
    });
    portrait.append(avatarImage, placeholder);
    avatarCell.append(portrait);
    tr.append(index, avatarCell);
    row.avatar = avatarImage;
    row.avatarPlaceholder = placeholder;
    row.inputs = {};
    row.errors = {};
    for (const field of fields) {
      const cell = element('td');
      cell.dataset.label = labels[field];
      const input = element('input');
      input.type = field === 'password' && !shown ? 'password' : 'text';
      input.name = field;
      input.value = row[field];
      input.className = 'textbox';
      input.placeholder = placeholders[field];
      input.autocomplete = field === 'password' ? 'new-password' : 'off';
      input.spellcheck = false;
      input.maxLength = field === 'password' ? 255 : 100;
      if (field === 'stuid') input.maxLength = 64;
      row.inputs[field] = input;
      if (field === 'qq') input.inputMode = 'numeric';
      if (field === 'qq') input.maxLength = 20;
      input.addEventListener('input', () => {
        row[field] = input.value;
        if (field === 'qq') updateAvatar(row);
        feedback(row);
        invalidate();
      });
      if (field === 'password') {
        const group = element('div', undefined, 'student-import-password');
        const random = element('button', '随机');
        random.type = 'button';
        row.random = random;
        random.addEventListener('click', () =>
          working(async () => {
            const result = await request('random', { count: 1 });
            row.password = result.passwords[0];
            input.value = row.password;
            feedback(row);
            invalidate();
          }),
        );
        group.append(input, random);
        cell.append(group);
      } else {
        cell.append(input);
        if (field === 'qq') {
          row.emailNote = element('small', '', 'student-import-email');
          row.emailNote.dataset.generatedEmail = '';
          row.emailNote.hidden = true;
          cell.append(row.emailNote);
        }
      }
      const messages = element('div', '', 'student-import-field-error');
      messages.id = `student-import-${row.key}-${field}-error`;
      messages.hidden = true;
      row.errors[field] = messages;
      cell.append(messages);
      tr.append(cell);
    }
    const actions = element('td', undefined, 'student-import-row-actions');
    const remove = element('button', '×', 'student-import-remove');
    remove.type = 'button';
    row.remove = remove;
    remove.addEventListener('click', () => {
      rows.delete(row.key);
      tr.remove();
      invalidate();
    });
    actions.append(remove);
    tr.append(actions);
    const statusCell = element('td', undefined, 'student-import-status-cell');
    row.status = element('div', undefined, 'student-import-status');
    row.status.dataset.rowStatus = '';
    row.status.setAttribute('aria-live', 'polite');
    const messages = element('div', undefined, 'student-import-field-error');
    messages.hidden = true;
    statusCell.append(row.status, messages);
    tr.append(statusCell);
    row.node = tr;
    row.messages = messages;
    rows.set(row.key, row);
    one('[data-rows]').append(tr);
    updateAvatar(row);
    updateCount();
    return row;
  }
  function serialize(row) {
    return { key: row.key, ...Object.fromEntries(fields.map((field) => [field, row[field]])) };
  }
  function activeRows() {
    return [...rows.values()].filter((row) => !row.created && fields.some((field) => field !== 'password' && row[field].trim()));
  }
  function applyRows(imported) {
    const count = activeRows().length;
    if (count + imported.length > 1000) throw new Error('一次最多导入 1000 名学生');
    for (const [key, row] of rows) {
      if (!row.created && fields.every((field) => field === 'password' || !row[field].trim())) {
        rows.delete(key);
        row.node.remove();
      }
    }
    imported.forEach(addRow);
    invalidate();
    one('[data-notice]').textContent = `已填入 ${imported.length} 名学生，可在下方继续修改。`;
    one('[data-notice]').hidden = false;
  }
  function renderResult(result, importing) {
    one('[data-notice]').hidden = true;
    const untouchedErrors = importing
      ? activeRows().filter((row) => row.issues?.length && !result.rows.some((item) => item.key === row.key)).length
      : 0;
    const remainingErrors = result.errors + untouchedErrors;
    const stats = one('[data-stats]');
    stats.replaceChildren();
    const values = importing
      ? [
        ['本次创建', result.created, 'success'],
        ['未导入', remainingErrors, 'warning'],
      ]
      : [
        ['可导入', result.ready, 'success'],
        ['需修正', result.errors, 'warning'],
      ];
    for (const [label, value, tone] of values) {
      const card = element('div', undefined, `student-import-stat ${tone}`);
      card.append(element('strong', String(value)), element('span', label));
      stats.append(card);
    }
    one('[data-result]').hidden = false;
    one('[data-result-note]').textContent = importing
      ? '已创建的账号可下载保存；未导入的行可以修改后重新预览。'
      : '错误行不会导入，其余校验通过的学生可正常创建。';
    for (const item of result.rows) {
      const row = rows.get(item.key);
      if (!row) continue;
      for (const field of fields) {
        row[field] = item[field];
        row.node.querySelector(`[name="${field}"]`).value = item[field];
      }
      feedback(row, item.issues, item.status, item.warnings);
      if (item.status === 'created') {
        row.created = true;
        row.node.dataset.created = '1';
        row.avatarUrl = item.avatarUrl;
        created.set(item.uid, serialize(row));
        downloaded = false;
      }
      updateAvatar(row);
    }
    prepared = importing ? null : result.rows.filter((row) => row.status === 'ready').map((row) => serialize(rows.get(row.key)));
    one('[data-submit-hint]').textContent = importing ? `累计创建 ${created.size} 个账号。` : `将创建 ${result.ready} 个新账号。`;
    one('[data-step="preview"]').classList.toggle('active', !importing);
    one('[data-step="done"]').classList.toggle('active', importing && !remainingErrors && !activeRows().length);
    one('[data-import]').textContent = prepared?.length ? `确认导入 ${prepared.length} 人` : '确认导入';
    one('[data-export]').textContent = created.size ? `下载已创建账号（${created.size}）` : '下载已创建账号';
  }
  const add = () => {
    if (rows.size >= 1000) {
      error('一次最多填写 1000 行');
      return;
    }
    const row = addRow();
    invalidate();
    one('.student-import-scroll').scrollTop = one('.student-import-scroll').scrollHeight;
    row.inputs.realname.focus({ preventScroll: true });
  };
  one('[data-add-row]').addEventListener('click', add);
  one('[data-add-more]').addEventListener('click', add);
  one('[data-show-password]').addEventListener('click', () => {
    shown = !shown;
    root.querySelectorAll('input[name="password"]').forEach((input) => {
      input.type = shown ? 'text' : 'password';
    });
    one('[data-show-password]').textContent = shown ? '隐藏密码' : '显示密码';
  });
  one('[data-random-password]').addEventListener('change', () =>
    working(async () => {
      invalidate();
      if (!one('[data-random-password]').checked) return;
      const empty = activeRows().filter((row) => !row.password.trim());
      if (!empty.length) return;
      const { passwords } = await request('random', { count: empty.length });
      empty.forEach((row, i) => {
        row.password = passwords[i];
        row.node.querySelector('[name="password"]').value = row.password;
      });
    }),
  );
  one('[data-upload]').addEventListener('click', () => one('[data-file]').click());
  one('[data-file]').addEventListener('change', () =>
    working(async () => {
      const file = one('[data-file]').files[0];
      one('[data-file]').value = '';
      if (!file) return;
      if (file.size > 4 * 1024 * 1024) throw new Error('导入文件不能超过 4 MiB');
      const body = new FormData();
      body.set('file', file);
      applyRows((await request('load', body)).rows);
      one('[data-file]').value = '';
    }),
  );
  const dialog = one('[data-paste-dialog]');
  one('[data-paste]').addEventListener('click', () => {
    error('', one('[data-paste-error]'));
    dialog.showModal();
    one('[data-paste-text]').focus();
  });
  root.querySelectorAll('[data-close-paste]').forEach((button) => button.addEventListener('click', () => dialog.close()));
  one('[data-apply-paste]').addEventListener('click', () =>
    working(async () => {
      applyRows((await request('load', { students: one('[data-paste-text]').value })).rows);
      dialog.close();
      one('[data-paste-text]').value = '';
    }, one('[data-paste-error]')),
  );
  one('[data-preview]').addEventListener('click', () =>
    working(async () => {
      const data = activeRows().map(serialize);
      if (!data.length) throw new Error('请至少填写一名学生的信息');
      renderResult(await request('preview', { rows: data, randomPassword: one('[data-random-password]').checked }), false);
    }),
  );
  one('[data-import]').addEventListener('click', () =>
    working(async () => {
      if (!prepared?.length) throw new Error('请先预览校验');
      const submitted = prepared;
      prepared = null;
      const combined = { rows: [], created: 0, errors: 0 };
      async function nextBatch(start) {
        one('[data-submit-hint]').textContent = `正在导入 ${start + 1}–${Math.min(start + 25, submitted.length)} / ${submitted.length} 人…`;
        let result;
        try {
          result = await request('import', { rows: submitted.slice(start, start + 25), randomPassword: false });
        } catch {
          importUncertain = true;
          throw new Error(`已确认创建 ${combined.created} 个账号；当前批次未收到结果，请保留本页并重新预览核对。`);
        }
        combined.rows.push(...result.rows);
        combined.created += result.created;
        combined.errors += result.errors;
        renderResult(combined, true);
        if (start + 25 < submitted.length) await nextBatch(start + 25);
      }
      await nextBatch(0);
      importUncertain = false;
    }),
  );
  one('[data-export]').addEventListener('click', () =>
    working(async () => {
      const blob = await request('export', { rows: [...created.values()] });
      const url = URL.createObjectURL(blob);
      const link = element('a');
      link.href = url;
      link.download = '已创建学生账号.xlsx';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      downloaded = true;
    }),
  );
  window.addEventListener('beforeunload', (event) => {
    if (busy || importUncertain || (!downloaded && created.size)) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  addRow();
});
