import {
  buildOriginPermissionPattern,
  parsePairingConfig,
  PLATFORM_LABELS,
} from './protocol.js';

const statusBar = document.getElementById('status-bar');
const bindingsList = document.getElementById('bindings-list');
const bindingCount = document.getElementById('binding-count');
const autoSyncSelect = document.getElementById('auto-sync-select');
const bindDetails = document.getElementById('bind-details');
const bindForm = document.getElementById('bind-form');
const configInput = document.getElementById('config-input');
const bindSubmit = document.getElementById('bind-submit');

function showStatus(text, kind = 'ok') {
  statusBar.textContent = text;
  statusBar.className = `ext-status ${kind}`;
}

function sendMsg(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (res) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!res?.ok) {
        reject(new Error(res?.error || '操作失败'));
        return;
      }
      resolve(res);
    });
  });
}

function renderBindings(bindings) {
  bindingCount.textContent = String(bindings.length);
  bindingsList.innerHTML = '';
  if (bindings.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'ext-empty';
    empty.textContent = '暂未绑定账号，在下方粘贴配对 JSON 即可开始。';
    bindingsList.appendChild(empty);
    bindDetails.open = true;
    return;
  }
  bindDetails.open = false;

  for (const b of bindings) {
    const card = document.createElement('article');
    card.className = 'ext-card';

    const top = document.createElement('div');
    top.className = 'ext-card-top';
    const name = document.createElement('span');
    name.className = 'ext-card-name';
    name.textContent = b.accountName;
    const pill = document.createElement('span');
    pill.className = `ext-pill ${b.platform}`;
    pill.textContent = PLATFORM_LABELS[b.platform] || b.platform;
    top.append(name, pill);

    const entMeta = document.createElement('div');
    entMeta.className = 'ext-meta';
    entMeta.textContent = [b.enterpriseName || 'dofwd-company', b.accountHandle].filter(Boolean).join(' · ');

    const syncMeta = document.createElement('div');
    if (b.lastSyncStatus === 'failed') {
      syncMeta.className = 'ext-meta err';
      syncMeta.textContent = `上次失败：${b.lastSyncError || '未知错误'}`;
    } else if (b.lastSyncAt) {
      syncMeta.className = 'ext-meta ok';
      syncMeta.textContent = `${b.lastSyncSummary || '同步成功'}（${new Date(b.lastSyncAt).toLocaleString('zh-CN', { hour12: false })}）`;
    } else {
      syncMeta.className = 'ext-meta';
      syncMeta.textContent = '尚未同步，登录对应平台后台后点击「立即同步」';
    }

    const actions = document.createElement('div');
    actions.className = 'ext-actions';

    const syncBtn = document.createElement('button');
    syncBtn.type = 'button';
    syncBtn.className = 'ext-btn ext-btn-primary';
    syncBtn.textContent = '立即同步';
    syncBtn.addEventListener('click', async () => {
      syncBtn.disabled = true;
      syncBtn.textContent = '采集中…';
      try {
        const res = await sendMsg({ type: 'SYNC_ACCOUNT', bindingId: b.id });
        showStatus(`「${b.accountName}」同步完成：${res.binding.lastSyncSummary}`, 'ok');
        await refreshState();
      } catch (err) {
        showStatus(err.message, 'err');
        await refreshState();
      }
    });

    const pingBtn = document.createElement('button');
    pingBtn.type = 'button';
    pingBtn.className = 'ext-btn';
    pingBtn.textContent = '测连通';
    pingBtn.addEventListener('click', async () => {
      pingBtn.disabled = true;
      try {
        const res = await sendMsg({ type: 'PING_ACCOUNT', bindingId: b.id });
        showStatus(`连接正常：${res.ping.enterprise.name} / ${res.ping.account.displayName}（v${res.ping.protocolVersion}）`, 'ok');
      } catch (err) {
        showStatus(`连通失败：${err.message}`, 'err');
      } finally {
        pingBtn.disabled = false;
      }
    });

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'ext-btn ext-btn-danger';
    removeBtn.textContent = '移除';
    removeBtn.addEventListener('click', async () => {
      try {
        await sendMsg({ type: 'REMOVE_ACCOUNT', bindingId: b.id });
        showStatus(`已移除「${b.accountName}」`, 'ok');
        await refreshState();
      } catch (err) {
        showStatus(err.message, 'err');
      }
    });

    actions.append(syncBtn, pingBtn, removeBtn);
    card.append(top, entMeta, syncMeta, actions);
    bindingsList.appendChild(card);
  }
}

async function refreshState() {
  const res = await sendMsg({ type: 'GET_STATE' });
  autoSyncSelect.value = String(res.autoSyncHours || 0);
  renderBindings(res.bindings || []);
}

autoSyncSelect.addEventListener('change', async () => {
  try {
    await sendMsg({ type: 'SET_AUTO_SYNC', hours: Number(autoSyncSelect.value) });
    showStatus(
      autoSyncSelect.value === '0'
        ? '已关闭定时自动同步'
        : `已开启每 ${autoSyncSelect.value} 小时低频自动同步（仅 Chrome 打开时运行）`,
      'ok',
    );
  } catch (err) {
    showStatus(err.message, 'err');
  }
});

bindForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  bindSubmit.disabled = true;
  bindSubmit.textContent = '正在校验…';
  try {
    const raw = configInput.value.trim();
    const parsed = parsePairingConfig(raw);
    const originPattern = buildOriginPermissionPattern(parsed.endpoint);
    const alreadyGranted = await chrome.permissions.contains({ origins: [originPattern] });
    if (!alreadyGranted) {
      const granted = await chrome.permissions.request({ origins: [originPattern] });
      if (!granted) {
        throw new Error(`未授予访问 ${originPattern} 的权限，请点击允许后重试`);
      }
    }
    const res = await sendMsg({ type: 'BIND_ACCOUNT', rawConfig: raw });
    configInput.value = '';
    showStatus(`绑定成功：${res.binding.enterpriseName || ''} · ${res.binding.accountName}`, 'ok');
    await refreshState();
  } catch (err) {
    showStatus(err.message, 'err');
  } finally {
    bindSubmit.disabled = false;
    bindSubmit.textContent = '校验并绑定';
  }
});

void refreshState().catch((err) => showStatus(err.message, 'err'));
