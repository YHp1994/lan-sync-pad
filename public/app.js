(function () {
  'use strict';

  const STORAGE_CID_KEY = 'lan_sync_pad_tab_cid';
  let savedCid = '';
  try {
    savedCid = sessionStorage.getItem(STORAGE_CID_KEY) || '';
    if (!savedCid) {
      savedCid = 'client_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      sessionStorage.setItem(STORAGE_CID_KEY, savedCid);
    }
  } catch (_) {
    savedCid = 'client_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }
  const CLIENT_ID = savedCid;

  const STORAGE_DID_KEY = 'lan_sync_pad_device_id';
  let savedDid = '';
  try {
    savedDid = localStorage.getItem(STORAGE_DID_KEY) || '';
    if (!savedDid) {
      savedDid = 'dev_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      localStorage.setItem(STORAGE_DID_KEY, savedDid);
    }
  } catch (_) {
    savedDid = '';
  }
  const DEVICE_ID = savedDid;
  const DEVICE_HINT =
    navigator.maxTouchPoints > 1 && /Macintosh/i.test(navigator.userAgent || '') ? 'ipad' : '';

  const state = {
    items: [],
    files: [],
    activeTab: 'text',
    unreadFiles: false,
    maxFileSizeMb: 2048,
    onlineCount: 1,
    onlineDevices: [],
    selfDeviceKey: '',
    connected: false,
    lanUrl: window.location.origin,
    selectedIp: ''
  };

  let ws = null;
  let reconnectTimer = null;
  let pendingFocusReqId = null;
  let dragSourceId = null;
  let globalDragDepth = 0;
  const updateTimers = new Map();
  const cqrState = {
    itemId: null,
    fileId: null,
    pngDataUrl: '',
    filename: 'qrcode.png',
    reqToken: 0
  };
  let previewingFile = null;

  // DOM Elements
  const presenceWrapEl = document.getElementById('presence-wrap');
  const connStatusEl = document.getElementById('conn-status');
  const connTextEl = document.getElementById('conn-text');
  const devicesPopoverEl = document.getElementById('devices-popover');
  const devicesListEl = document.getElementById('devices-list');
  const cardsListEl = document.getElementById('cards-list');
  const emptyStateEl = document.getElementById('empty-state');
  const btnAddItem = document.getElementById('btn-add-item');
  const btnEmptyAdd = document.getElementById('btn-empty-add');
  const btnCopyAll = document.getElementById('btn-copy-all');
  const btnOpenQr = document.getElementById('btn-open-qr');
  const btnCloseQr = document.getElementById('btn-close-qr');
  const qrPanelEl = document.getElementById('qr-panel');
  const qrBackdropEl = document.getElementById('qr-backdrop');
  const qrSvgContainer = document.getElementById('qr-svg-container');
  const lanUrlTextEl = document.getElementById('lan-url-text');
  const btnCopyUrl = document.getElementById('btn-copy-url');
  const nicSelectorWrap = document.getElementById('nic-selector-wrap');
  const nicSelectEl = document.getElementById('nic-select');
  const toastContainer = document.getElementById('toast-container');
  const cqrOverlayEl = document.getElementById('cqr-overlay');
  const cqrTitleEl = document.getElementById('cqr-title');
  const cqrStatusEl = document.getElementById('cqr-status');
  const cqrImgEl = document.getElementById('cqr-img');
  const cqrPreviewEl = document.getElementById('cqr-preview');
  const btnCloseCqr = document.getElementById('btn-close-cqr');
  const btnCqrCopyImg = document.getElementById('btn-cqr-copy-img');
  const btnCqrDownload = document.getElementById('btn-cqr-download');
  const btnCqrOpenLink = document.getElementById('btn-cqr-open-link');

  // Mode Tabs & File Transfer DOM Elements
  const tabBtnText = document.getElementById('tab-btn-text');
  const tabBtnFiles = document.getElementById('tab-btn-files');
  const tabCountTextEl = document.getElementById('tab-count-text');
  const tabCountFilesEl = document.getElementById('tab-count-files');
  const tabUnreadFilesEl = document.getElementById('tab-unread-files');
  const viewTextEl = document.getElementById('view-text');
  const viewFilesEl = document.getElementById('view-files');
  const toolbarTextGroup = document.getElementById('toolbar-text-group');
  const toolbarFilesGroup = document.getElementById('toolbar-files-group');
  const btnPickFiles = document.getElementById('btn-pick-files');
  const btnClearFiles = document.getElementById('btn-clear-files');
  const filePickerInput = document.getElementById('file-picker-input');
  const uploadDropzone = document.getElementById('upload-dropzone');
  const dropzoneLimitHint = document.getElementById('dropzone-limit-hint');
  const uploadQueueEl = document.getElementById('upload-queue');
  const filesEmptyStateEl = document.getElementById('files-empty-state');
  const filesListEl = document.getElementById('files-list');
  const globalDropOverlay = document.getElementById('global-drop-overlay');
  const imgPreviewOverlay = document.getElementById('img-preview-overlay');
  const imgPreviewTitleEl = document.getElementById('img-preview-title');
  const imgPreviewEl = document.getElementById('img-preview-el');
  const btnCloseImgPreview = document.getElementById('btn-close-img-preview');
  const btnImgPreviewQr = document.getElementById('btn-img-preview-qr');
  const btnImgPreviewCopy = document.getElementById('btn-img-preview-copy');
  const btnImgPreviewDownload = document.getElementById('btn-img-preview-download');

  function showToast(message) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    toastContainer.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 1800);
  }

  /**
   * Dual-channel clipboard copy supporting both HTTPS/localhost and LAN HTTP (http://192.168.x.x)
   */
  async function copyTextToClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) {
        // Fallback below
      }
    }

    const scrollX = window.scrollX;
    const scrollY = window.scrollY;
    const temp = document.createElement('textarea');
    temp.value = text;
    temp.setAttribute('readonly', '');
    temp.style.position = 'fixed';
    temp.style.top = '0';
    temp.style.left = '-9999px';
    temp.style.fontSize = '16px';
    temp.style.opacity = '0';
    document.body.appendChild(temp);

    temp.focus({ preventScroll: true });
    temp.select();
    temp.setSelectionRange(0, temp.value.length);

    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (_) {
      ok = false;
    }

    document.body.removeChild(temp);
    window.scrollTo(scrollX, scrollY);
    return ok;
  }

  function flashCopiedButton(btn, originalHtml, copiedText = '✓ 已复制') {
    if (btn._copyResetTimer) clearTimeout(btn._copyResetTimer);
    btn.classList.add('btn-copied');
    btn.textContent = copiedText;
    btn._copyResetTimer = setTimeout(() => {
      btn.classList.remove('btn-copied');
      btn.innerHTML = originalHtml;
    }, 1500);
  }

  function formatMetaStats(content) {
    const len = content.length;
    if (len === 0) return '空内容';
    const lines = content.split(/\r\n|\r|\n/).length;
    return `${len} 字 · ${lines} 行`;
  }

  function autoResizeTextarea(textarea) {
    textarea.style.height = 'auto';
    const targetHeight = Math.min(520, Math.max(92, textarea.scrollHeight));
    textarea.style.height = targetHeight + 'px';
  }

  function formatDeviceSummaryText() {
    const devs = state.onlineDevices;
    const count = devs.length || state.onlineCount || 1;
    if (!devs.length) {
      return `实时同步中 · ${count} 台设备在线`;
    }
    if (devs.length <= 2) {
      const names = devs.map((d) => `${d.icon} ${d.name}`).join(' · ');
      return `实时同步 · ${count} 台在线 (${names})`;
    }
    const icons = devs.slice(0, 3).map((d) => d.icon).join(' ');
    const extra = devs.length > 3 ? ` +${devs.length - 3}` : '';
    return `实时同步 · ${count} 台在线 (${icons}${extra})`;
  }

  function renderDevicesPopover() {
    if (!devicesListEl) return;
    devicesListEl.innerHTML = '';
    const devs = state.onlineDevices;
    if (!devs.length) {
      const emptyLi = document.createElement('li');
      emptyLi.className = 'device-row';
      emptyLi.textContent = state.connected ? '正在获取设备列表...' : '当前处于离线重连状态';
      devicesListEl.appendChild(emptyLi);
      return;
    }

    const sorted = [...devs].sort((a, b) => {
      const aSelf = a.deviceKey === state.selfDeviceKey ? 1 : 0;
      const bSelf = b.deviceKey === state.selfDeviceKey ? 1 : 0;
      return bSelf - aSelf;
    });

    for (const dev of sorted) {
      const li = document.createElement('li');
      li.className = 'device-row';

      const iconEl = document.createElement('span');
      iconEl.className = 'device-row-icon';
      iconEl.textContent = dev.icon || '🌐';

      const body = document.createElement('div');
      body.className = 'device-row-body';

      const titleRow = document.createElement('div');
      titleRow.className = 'device-row-title';
      const mainLabel = document.createElement('span');
      mainLabel.textContent = `${dev.name} · ${dev.browser}`;
      titleRow.appendChild(mainLabel);

      if (dev.deviceKey === state.selfDeviceKey) {
        const selfTag = document.createElement('span');
        selfTag.className = 'device-tag self';
        selfTag.textContent = '当前设备';
        titleRow.appendChild(selfTag);
      }

      if (dev.tabCount > 1) {
        const tabTag = document.createElement('span');
        tabTag.className = 'device-tag';
        tabTag.textContent = `${dev.tabCount} 个页面`;
        titleRow.appendChild(tabTag);
      }

      const subRow = document.createElement('div');
      subRow.className = 'device-row-sub';
      subRow.textContent = dev.isHost
        ? `服务端本机 (${dev.ip})`
        : `局域网 IP · ${dev.ip}`;

      body.append(titleRow, subRow);
      li.append(iconEl, body);
      devicesListEl.appendChild(li);
    }
  }

  function toggleDevicesPopover(forceOpen) {
    const shouldOpen =
      typeof forceOpen === 'boolean' ? forceOpen : devicesPopoverEl.classList.contains('hidden');
    devicesPopoverEl.classList.toggle('hidden', !shouldOpen);
    connStatusEl.setAttribute('aria-expanded', String(shouldOpen));
    if (shouldOpen) renderDevicesPopover();
  }

  function updateConnectionUi() {
    if (state.connected) {
      connStatusEl.dataset.state = 'online';
      connTextEl.textContent = formatDeviceSummaryText();
    } else {
      connStatusEl.dataset.state = 'offline';
      connTextEl.textContent = '连接断开，正在重连...';
    }
    if (devicesPopoverEl && !devicesPopoverEl.classList.contains('hidden')) {
      renderDevicesPopover();
    }
  }

  async function sendAction(payload) {
    const message = {
      ...payload,
      clientId: CLIENT_ID,
      requestId: payload.requestId || 'req_' + Math.random().toString(36).slice(2, 9)
    };

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
      return;
    }

    try {
      await fetch('/api/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(message)
      });
    } catch (err) {
      console.warn('Action fallback failed:', err);
    }
  }

  function scheduleItemUpdate(id, patch, immediate = false) {
    const key = id;
    const prev = updateTimers.get(key);
    const mergedPatch = prev ? { ...prev.patch, ...patch } : { ...patch };
    if (prev) clearTimeout(prev.timer);

    const cardEl = cardsListEl.querySelector(`.pad-card[data-id="${id}"]`);
    const syncTag = cardEl ? cardEl.querySelector('.card-sync-tag') : null;
    if (syncTag) syncTag.textContent = '同步中...';

    const flush = () => {
      updateTimers.delete(key);
      sendAction({ type: 'item:update', id, ...mergedPatch });
    };

    if (immediate) {
      flush();
    } else {
      const timer = setTimeout(flush, 120);
      updateTimers.set(key, { timer, patch: mergedPatch });
    }
  }

  function refreshIndicesAndButtons() {
    const cards = Array.from(cardsListEl.querySelectorAll('.pad-card'));
    const total = cards.length;
    emptyStateEl.classList.toggle('hidden', total > 0);
    btnCopyAll.disabled = state.items.every((it) => !it.content.trim());
    if (tabCountTextEl) tabCountTextEl.textContent = String(total);

    cards.forEach((cardEl, idx) => {
      const idxBadge = cardEl.querySelector('.card-index');
      if (idxBadge) idxBadge.textContent = `#${idx + 1}`;
      const upBtn = cardEl.querySelector('.move-up-btn');
      const downBtn = cardEl.querySelector('.move-down-btn');
      if (upBtn) upBtn.disabled = idx === 0;
      if (downBtn) downBtn.disabled = idx === total - 1;
    });
  }

  function moveItemByOffset(id, offset) {
    const idx = state.items.findIndex((it) => it.id === id);
    const targetIdx = idx + offset;
    if (idx < 0 || targetIdx < 0 || targetIdx >= state.items.length) return;

    const copy = [...state.items];
    const [moved] = copy.splice(idx, 1);
    copy.splice(targetIdx, 0, moved);
    state.items = copy;
    applyDomOrder(copy.map((it) => it.id));
    sendAction({ type: 'item:reorder', orderedIds: copy.map((it) => it.id) });
  }

  function applyDomOrder(orderedIds) {
    const cardMap = new Map();
    for (const el of cardsListEl.querySelectorAll('.pad-card')) {
      cardMap.set(el.dataset.id, el);
    }
    for (const id of orderedIds) {
      const el = cardMap.get(id);
      if (el) cardsListEl.appendChild(el);
    }
    refreshIndicesAndButtons();
  }

  function createCardElement(item) {
    const card = document.createElement('article');
    card.className = 'pad-card';
    card.dataset.id = item.id;

    card.innerHTML = `
      <div class="card-header">
        <span class="drag-handle" title="拖拽调整顺序" draggable="true">⋮⋮</span>
        <span class="card-index">#1</span>
        <input
          type="text"
          class="card-title-input"
          placeholder="标题 / 备注（可选）"
          maxlength="200"
          aria-label="输入框标题"
        />
        <div class="card-header-actions">
          <button type="button" class="btn-icon move-up-btn" title="上移" aria-label="上移">↑</button>
          <button type="button" class="btn-icon move-down-btn" title="下移" aria-label="下移">↓</button>
          <button type="button" class="btn-icon delete-btn" title="删除此输入框" aria-label="删除">🗑</button>
        </div>
      </div>
      <textarea
        class="card-textarea"
        rows="3"
        placeholder="在此输入或粘贴文本，内网设备将实时同步展示..."
        aria-label="同步文本内容"
      ></textarea>
      <div class="card-footer">
        <div class="card-meta">
          <span class="card-stats"></span>
          <span class="card-sync-tag"></span>
        </div>
        <div class="card-footer-actions">
          <button type="button" class="btn btn-sm btn-ghost clear-btn">清空</button>
          <button type="button" class="btn btn-sm btn-secondary content-qr-btn">二维码</button>
          <button type="button" class="btn btn-sm btn-primary copy-main-btn">一键复制</button>
        </div>
      </div>
    `;

    const dragHandle = card.querySelector('.drag-handle');
    const titleInput = card.querySelector('.card-title-input');
    const textarea = card.querySelector('.card-textarea');
    const statsEl = card.querySelector('.card-stats');
    const clearBtn = card.querySelector('.clear-btn');
    const contentQrBtn = card.querySelector('.content-qr-btn');
    const copyBtn = card.querySelector('.copy-main-btn');
    const upBtn = card.querySelector('.move-up-btn');
    const downBtn = card.querySelector('.move-down-btn');
    const deleteBtn = card.querySelector('.delete-btn');

    titleInput.value = item.title || '';
    textarea.value = item.content || '';
    statsEl.textContent = formatMetaStats(textarea.value);
    clearBtn.disabled = textarea.value.length === 0;
    contentQrBtn.disabled = textarea.value.length === 0;

    let titleComposing = false;
    let contentComposing = false;

    titleInput.addEventListener('compositionstart', () => { titleComposing = true; });
    titleInput.addEventListener('compositionend', () => {
      titleComposing = false;
      item.title = titleInput.value;
      scheduleItemUpdate(item.id, { title: titleInput.value });
    });
    titleInput.addEventListener('input', () => {
      item.title = titleInput.value;
      if (!titleComposing) {
        scheduleItemUpdate(item.id, { title: titleInput.value });
      }
    });

    const syncLocalContent = (immediate = false) => {
      item.content = textarea.value;
      statsEl.textContent = formatMetaStats(textarea.value);
      clearBtn.disabled = textarea.value.length === 0;
      contentQrBtn.disabled = textarea.value.length === 0;
      btnCopyAll.disabled = state.items.every((it) => !it.content.trim());
      autoResizeTextarea(textarea);
      scheduleItemUpdate(item.id, { content: textarea.value }, immediate);
    };

    textarea.addEventListener('compositionstart', () => { contentComposing = true; });
    textarea.addEventListener('compositionend', () => {
      contentComposing = false;
      syncLocalContent(false);
    });
    textarea.addEventListener('input', () => {
      item.content = textarea.value;
      statsEl.textContent = formatMetaStats(textarea.value);
      clearBtn.disabled = textarea.value.length === 0;
      contentQrBtn.disabled = textarea.value.length === 0;
      btnCopyAll.disabled = state.items.every((it) => !it.content.trim());
      autoResizeTextarea(textarea);
      if (!contentComposing) {
        scheduleItemUpdate(item.id, { content: textarea.value }, false);
      }
    });

    clearBtn.addEventListener('click', () => {
      if (!textarea.value) return;
      textarea.value = '';
      syncLocalContent(true);
      textarea.focus();
      showToast('已清空内容');
    });

    contentQrBtn.addEventListener('click', () => {
      if (!textarea.value) {
        showToast('当前输入框为空');
        return;
      }
      openContentQrModal(item.id);
    });

    copyBtn.addEventListener('click', async () => {
      if (!textarea.value) {
        showToast('当前输入框为空');
        return;
      }
      const ok = await copyTextToClipboard(textarea.value);
      if (ok) {
        flashCopiedButton(copyBtn, '一键复制', '✓ 已复制');
        showToast('已复制到剪贴板');
      } else {
        textarea.focus();
        textarea.select();
        showToast('请长按或按 Ctrl/Cmd+C 复制');
      }
    });

    upBtn.addEventListener('click', () => moveItemByOffset(item.id, -1));
    downBtn.addEventListener('click', () => moveItemByOffset(item.id, 1));

    deleteBtn.addEventListener('click', () => {
      const hasContent = (titleInput.value && titleInput.value.trim()) || (textarea.value && textarea.value.trim());
      if (hasContent && !deleteBtn.dataset.confirming) {
        deleteBtn.dataset.confirming = '1';
        deleteBtn.classList.add('btn-danger-confirm');
        deleteBtn.textContent = '确认';
        deleteBtn.style.width = '48px';
        deleteBtn.style.fontSize = '12px';
        deleteBtn._confirmTimer = setTimeout(() => {
          delete deleteBtn.dataset.confirming;
          deleteBtn.classList.remove('btn-danger-confirm');
          deleteBtn.textContent = '🗑';
          deleteBtn.style.width = '';
          deleteBtn.style.fontSize = '';
        }, 2500);
        return;
      }
      sendAction({ type: 'item:delete', id: item.id });
    });

    setupCardDragAndDrop(card, dragHandle, item.id);
    requestAnimationFrame(() => autoResizeTextarea(textarea));
    return card;
  }

  function setupCardDragAndDrop(card, handle, itemId) {
    handle.addEventListener('dragstart', (e) => {
      dragSourceId = itemId;
      card.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', itemId);
    });

    handle.addEventListener('dragend', () => {
      dragSourceId = null;
      card.classList.remove('dragging');
      for (const el of cardsListEl.querySelectorAll('.pad-card')) {
        el.classList.remove('drag-over');
      }
    });

    card.addEventListener('dragover', (e) => {
      if (!dragSourceId || dragSourceId === itemId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      card.classList.add('drag-over');
    });

    card.addEventListener('dragleave', () => {
      card.classList.remove('drag-over');
    });

    card.addEventListener('drop', (e) => {
      e.preventDefault();
      card.classList.remove('drag-over');
      if (!dragSourceId || dragSourceId === itemId) return;

      const fromIdx = state.items.findIndex((it) => it.id === dragSourceId);
      const toIdx = state.items.findIndex((it) => it.id === itemId);
      if (fromIdx === -1 || toIdx === -1) return;

      const copy = [...state.items];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved);
      state.items = copy;
      const orderedIds = copy.map((it) => it.id);
      applyDomOrder(orderedIds);
      sendAction({ type: 'item:reorder', orderedIds });
    });
  }

  function reconcileFullItems(nextItems) {
    state.items = Array.isArray(nextItems) ? nextItems : [];
    const existingMap = new Map();
    for (const el of cardsListEl.querySelectorAll('.pad-card')) {
      existingMap.set(el.dataset.id, el);
    }

    const nextIds = new Set(state.items.map((it) => it.id));
    for (const [id, el] of existingMap.entries()) {
      if (!nextIds.has(id)) el.remove();
    }

    for (const item of state.items) {
      let cardEl = existingMap.get(item.id);
      if (!cardEl) {
        cardEl = createCardElement(item);
        cardsListEl.appendChild(cardEl);
      } else {
        cardsListEl.appendChild(cardEl);
        patchCardDom(cardEl, item, false);
      }
    }
    refreshIndicesAndButtons();
  }

  function patchCardDom(cardEl, item, isOwnEcho) {
    const syncTag = cardEl.querySelector('.card-sync-tag');
    if (syncTag) {
      syncTag.textContent = '✓ 已同步';
      clearTimeout(syncTag._fadeTimer);
      syncTag._fadeTimer = setTimeout(() => {
        syncTag.textContent = '';
      }, 1600);
    }

    if (isOwnEcho) return;

    const titleInput = cardEl.querySelector('.card-title-input');
    const textarea = cardEl.querySelector('.card-textarea');
    const statsEl = cardEl.querySelector('.card-stats');
    const clearBtn = cardEl.querySelector('.clear-btn');
    const contentQrBtn = cardEl.querySelector('.content-qr-btn');

    if (titleInput && titleInput.value !== item.title) {
      titleInput.value = item.title || '';
    }
    if (textarea && textarea.value !== item.content) {
      textarea.value = item.content || '';
      autoResizeTextarea(textarea);
      if (statsEl) statsEl.textContent = formatMetaStats(textarea.value);
      if (clearBtn) clearBtn.disabled = textarea.value.length === 0;
      if (contentQrBtn) contentQrBtn.disabled = textarea.value.length === 0;
    }
  }

  function handleServerMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return;
    const isOwn = msg.clientId === CLIENT_ID;

    if (msg.type === 'state:init') {
      if (typeof msg.onlineCount === 'number') state.onlineCount = msg.onlineCount;
      if (Array.isArray(msg.onlineDevices)) state.onlineDevices = msg.onlineDevices;
      if (typeof msg.selfDeviceKey === 'string') state.selfDeviceKey = msg.selfDeviceKey;
      if (typeof msg.maxFileSizeMb === 'number') {
        state.maxFileSizeMb = msg.maxFileSizeMb;
        const gbLabel = msg.maxFileSizeMb >= 1024 ? `${(msg.maxFileSizeMb / 1024).toFixed(0)}GB` : `${msg.maxFileSizeMb}MB`;
        dropzoneLimitHint.textContent = `支持电脑 ↔ 手机双向互传 · 单文件最高 ${gbLabel} 流式直传`;
      }
      updateConnectionUi();
      reconcileFullItems(msg.items);
      if (Array.isArray(msg.files)) {
        reconcileFullFiles(msg.files);
      }
      return;
    }

    if (msg.type === 'file:add' && msg.file) {
      if (!state.files.some((f) => f.id === msg.file.id)) {
        state.files.unshift(msg.file);
        const cardEl = createFileCardElement(msg.file);
        filesListEl.prepend(cardEl);
        refreshFilesUi();
        if (!isOwn) {
          if (state.activeTab !== 'files') {
            state.unreadFiles = true;
            tabUnreadFilesEl.classList.remove('hidden');
          }
          showToast(`📁 收到新文件：${msg.file.originalName}`);
        }
      }
      return;
    }

    if (msg.type === 'file:delete' && msg.id) {
      state.files = state.files.filter((f) => f.id !== msg.id);
      const cardEl = filesListEl.querySelector(`.file-card[data-id="${msg.id}"]`);
      if (cardEl) cardEl.remove();
      refreshFilesUi();
      if (cqrState.fileId === msg.id) closeContentQrModal();
      if (previewingFile && previewingFile.id === msg.id) closeImagePreviewModal();
      if (isOwn) showToast('已删除文件');
      return;
    }

    if (msg.type === 'file:clear') {
      state.files = [];
      filesListEl.innerHTML = '';
      refreshFilesUi();
      if (cqrState.fileId) closeContentQrModal();
      if (previewingFile) closeImagePreviewModal();
      showToast('已清空全部文件');
      return;
    }

    if (msg.type === 'presence:update') {
      if (typeof msg.onlineCount === 'number') state.onlineCount = msg.onlineCount;
      if (Array.isArray(msg.onlineDevices)) state.onlineDevices = msg.onlineDevices;
      updateConnectionUi();
      return;
    }

    if (msg.type === 'item:add' && msg.item) {
      if (!state.items.some((it) => it.id === msg.item.id)) {
        state.items.push(msg.item);
        const cardEl = createCardElement(msg.item);
        cardsListEl.appendChild(cardEl);
        refreshIndicesAndButtons();

        if (isOwn && msg.requestId === pendingFocusReqId) {
          pendingFocusReqId = null;
          const textarea = cardEl.querySelector('.card-textarea');
          cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          if (textarea) textarea.focus();
        }
      }
      return;
    }

    if (msg.type === 'item:update' && msg.item) {
      const idx = state.items.findIndex((it) => it.id === msg.item.id);
      if (idx !== -1) state.items[idx] = msg.item;
      const cardEl = cardsListEl.querySelector(`.pad-card[data-id="${msg.item.id}"]`);
      if (cardEl) patchCardDom(cardEl, msg.item, isOwn);
      refreshIndicesAndButtons();
      if (cqrState.itemId === msg.item.id) {
        if (!msg.item.content) closeContentQrModal();
        else openContentQrModal(msg.item.id);
      }
      return;
    }

    if (msg.type === 'item:delete' && msg.id) {
      state.items = state.items.filter((it) => it.id !== msg.id);
      const cardEl = cardsListEl.querySelector(`.pad-card[data-id="${msg.id}"]`);
      if (cardEl) cardEl.remove();
      refreshIndicesAndButtons();
      if (cqrState.itemId === msg.id) closeContentQrModal();
      if (isOwn) showToast('已删除输入框');
      return;
    }

    if (msg.type === 'item:reorder' && Array.isArray(msg.orderedIds)) {
      const map = new Map(state.items.map((it) => [it.id, it]));
      const ordered = [];
      for (const id of msg.orderedIds) {
        if (map.has(id)) {
          ordered.push(map.get(id));
          map.delete(id);
        }
      }
      for (const rest of map.values()) ordered.push(rest);
      state.items = ordered;
      applyDomOrder(state.items.map((it) => it.id));
    }
  }

  function connectWebSocket() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsQuery =
      `?cid=${encodeURIComponent(CLIENT_ID)}` +
      `&did=${encodeURIComponent(DEVICE_ID)}` +
      `&dh=${encodeURIComponent(DEVICE_HINT)}`;
    ws = new WebSocket(`${proto}//${window.location.host}/ws${wsQuery}`);

    ws.addEventListener('open', () => {
      state.connected = true;
      updateConnectionUi();
    });

    ws.addEventListener('message', (event) => {
      try {
        handleServerMessage(JSON.parse(event.data));
      } catch (err) {
        console.warn('Invalid WS payload:', err);
      }
    });

    ws.addEventListener('close', () => {
      state.connected = false;
      updateConnectionUi();
      reconnectTimer = setTimeout(connectWebSocket, 1500);
    });

    ws.addEventListener('error', () => {
      ws.close();
    });
  }

  async function loadNetworkInfo(preferredIp = '') {
    try {
      const query = preferredIp ? `?ip=${encodeURIComponent(preferredIp)}` : '';
      const res = await fetch(`/api/info${query}`);
      if (!res.ok) return;
      const info = await res.json();
      state.lanUrl = info.primaryUrl || window.location.origin;
      state.selectedIp = info.selectedIp || '';

      lanUrlTextEl.textContent = state.lanUrl;
      qrSvgContainer.innerHTML = info.qrSvg || '<div class="qr-loading">无法生成二维码</div>';

      if (Array.isArray(info.candidates) && info.candidates.length > 1) {
        nicSelectorWrap.classList.remove('hidden');
        nicSelectEl.innerHTML = '';
        for (const c of info.candidates) {
          const opt = document.createElement('option');
          opt.value = c.ip;
          opt.textContent = c.label;
          opt.selected = c.ip === info.selectedIp;
          nicSelectEl.appendChild(opt);
        }
      } else {
        nicSelectorWrap.classList.add('hidden');
      }
    } catch (err) {
      console.warn('Failed to load LAN QR info:', err);
    }
  }

  function triggerAddNewItem() {
    const reqId = 'req_' + Math.random().toString(36).slice(2, 9);
    pendingFocusReqId = reqId;
    sendAction({ type: 'item:add', title: '', content: '', requestId: reqId });
  }

  function toggleMobileQrModal(open) {
    qrPanelEl.classList.toggle('open', open);
    qrBackdropEl.classList.toggle('hidden', !open);
  }

  function detectDirectHttpUrl(rawText) {
    if (typeof rawText !== 'string') return '';
    const candidate = rawText.trim();
    if (!/^https?:\/\/\S+$/i.test(candidate)) return '';
    try {
      const parsed = new URL(candidate);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
    } catch (_) {
      return '';
    }
  }

  function sanitizeFilename(name) {
    const cleaned = String(name || '')
      .trim()
      .replace(/[\\/:*?"<>|\s]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    return cleaned || 'content';
  }

  async function showQrDialog({ title, qrText, previewText, directUrl, linkLabel, downloadName, itemId = null, fileId = null }) {
    cqrTitleEl.textContent = title;
    cqrPreviewEl.textContent = previewText || qrText;
    cqrState.itemId = itemId;
    cqrState.fileId = fileId;
    cqrState.pngDataUrl = '';
    cqrState.filename = downloadName || 'qrcode.png';
    const token = ++cqrState.reqToken;

    if (directUrl) {
      btnCqrOpenLink.href = directUrl;
      btnCqrOpenLink.textContent = linkLabel || '直接打开链接 ↗';
      btnCqrOpenLink.classList.remove('hidden');
    } else {
      btnCqrOpenLink.removeAttribute('href');
      btnCqrOpenLink.classList.add('hidden');
    }

    cqrImgEl.classList.add('hidden');
    cqrStatusEl.className = 'qr-loading';
    cqrStatusEl.textContent = '正在生成二维码...';
    cqrStatusEl.classList.remove('hidden');
    btnCqrCopyImg.disabled = true;
    btnCqrDownload.disabled = true;
    cqrOverlayEl.classList.remove('hidden');

    try {
      const res = await fetch('/api/qrcode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: qrText })
      });
      const data = await res.json();
      if (token !== cqrState.reqToken) return;

      if (!res.ok || !data.ok || !data.pngDataUrl) {
        cqrStatusEl.className = 'cqr-error-text';
        cqrStatusEl.textContent = (data && data.error) || '生成二维码失败';
        return;
      }

      cqrState.pngDataUrl = data.pngDataUrl;
      cqrImgEl.src = data.pngDataUrl;
      cqrStatusEl.classList.add('hidden');
      cqrImgEl.classList.remove('hidden');
      btnCqrCopyImg.disabled = false;
      btnCqrDownload.disabled = false;
    } catch (_) {
      if (token !== cqrState.reqToken) return;
      cqrStatusEl.className = 'cqr-error-text';
      cqrStatusEl.textContent = '网络请求失败，请稍后重试';
    }
  }

  async function openContentQrModal(itemId) {
    const idx = state.items.findIndex((it) => it.id === itemId);
    const item = idx !== -1 ? state.items[idx] : null;
    const cardEl = cardsListEl.querySelector(`.pad-card[data-id="${itemId}"]`);
    const textarea = cardEl ? cardEl.querySelector('.card-textarea') : null;
    const titleInput = cardEl ? cardEl.querySelector('.card-title-input') : null;

    const rawText = textarea ? textarea.value : item ? item.content : '';
    if (!rawText) {
      showToast('当前输入框为空');
      return;
    }

    const displayTitle = (titleInput ? titleInput.value : item ? item.title : '').trim();
    const labelPrefix = idx !== -1 ? `#${idx + 1}` : '';
    await showQrDialog({
      title: displayTitle ? `${labelPrefix} ${displayTitle} · 二维码` : `${labelPrefix} 内容二维码`,
      qrText: rawText,
      previewText: rawText,
      directUrl: detectDirectHttpUrl(rawText),
      linkLabel: '直接打开链接 ↗',
      downloadName: `qrcode-${sanitizeFilename(displayTitle || labelPrefix)}.png`,
      itemId
    });
  }

  function buildLanFileDownloadUrl(fileId) {
    const base = (state.lanUrl || window.location.origin).replace(/\/$/, '');
    return `${base}/api/files/${encodeURIComponent(fileId)}/download`;
  }

  function openFileDownloadQrModal(fileRecord) {
    if (!fileRecord) return;
    const lanDownloadUrl = buildLanFileDownloadUrl(fileRecord.id);
    showQrDialog({
      title: `📦 ${fileRecord.originalName}`,
      qrText: lanDownloadUrl,
      previewText: `手机扫码直接下载 (${formatBytes(fileRecord.size)})：\n${lanDownloadUrl}`,
      directUrl: `/api/files/${encodeURIComponent(fileRecord.id)}/download`,
      linkLabel: '本机直接下载文件 ↗',
      downloadName: `qrcode-${sanitizeFilename(fileRecord.originalName)}.png`,
      fileId: fileRecord.id
    });
  }

  function closeContentQrModal() {
    cqrState.itemId = null;
    cqrState.fileId = null;
    cqrState.pngDataUrl = '';
    cqrOverlayEl.classList.add('hidden');
  }

  function openImagePreviewModal(fileRecord) {
    if (!fileRecord) return;
    previewingFile = fileRecord;
    imgPreviewTitleEl.textContent = `${fileRecord.originalName} (${formatBytes(fileRecord.size)})`;
    imgPreviewEl.src = `/api/files/${encodeURIComponent(fileRecord.id)}/preview`;
    btnImgPreviewDownload.href = `/api/files/${encodeURIComponent(fileRecord.id)}/download`;
    btnImgPreviewDownload.setAttribute('download', fileRecord.originalName);
    imgPreviewOverlay.classList.remove('hidden');
  }

  function closeImagePreviewModal() {
    previewingFile = null;
    imgPreviewEl.removeAttribute('src');
    imgPreviewOverlay.classList.add('hidden');
  }

  function convertImgElementToPngBlob(imgEl) {
    return new Promise((resolve, reject) => {
      const render = () => {
        try {
          const w = imgEl.naturalWidth;
          const h = imgEl.naturalHeight;
          if (!w || !h) {
            reject(new Error('图片尚未加载完成'));
            return;
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(imgEl, 0, 0);
          canvas.toBlob((blob) => {
            if (blob) resolve(blob);
            else reject(new Error('Canvas 导出 PNG 失败'));
          }, 'image/png');
        } catch (err) {
          reject(err);
        }
      };

      if (imgEl.complete && imgEl.naturalWidth > 0) {
        render();
      } else {
        imgEl.addEventListener('load', render, { once: true });
        imgEl.addEventListener('error', () => reject(new Error('图片加载失败')), { once: true });
      }
    });
  }

  function fallbackExecCommandCopyImage(imgEl) {
    if (!imgEl || !imgEl.complete || !imgEl.naturalWidth) return false;
    const sel = window.getSelection();
    if (!sel) return false;
    let ok = false;
    try {
      sel.removeAllRanges();
      const range = document.createRange();
      range.selectNode(imgEl);
      sel.addRange(range);
      ok = document.execCommand('copy');
    } catch (_) {
      ok = false;
    } finally {
      try {
        sel.removeAllRanges();
      } catch (_) {}
    }
    return ok;
  }

  async function copyPreviewImageToClipboard() {
    if (!previewingFile) return;

    if (navigator.clipboard && window.ClipboardItem && window.isSecureContext) {
      try {
        const previewUrl = `/api/files/${encodeURIComponent(previewingFile.id)}/preview`;
        const pngBlobPromise =
          previewingFile.mimeType === 'image/png'
            ? fetch(previewUrl).then((r) => {
                if (!r.ok) throw new Error('Fetch failed');
                return r.blob();
              })
            : convertImgElementToPngBlob(imgPreviewEl);

        await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': pngBlobPromise })]);
        flashCopiedButton(btnImgPreviewCopy, '一键复制', '✓ 已复制');
        showToast('图片已复制，可直接粘贴到微信 / 飞书');
        return;
      } catch (_) {
        // Fall through to DOM selection copy fallback
      }
    }

    if (fallbackExecCommandCopyImage(imgPreviewEl)) {
      flashCopiedButton(btnImgPreviewCopy, '一键复制', '✓ 已复制');
      showToast('图片已复制到剪贴板');
      return;
    }

    showToast('当前环境限制脚本复制图片，请直接长按或右键上方图片选择「复制」');
  }

  async function copyContentQrImage() {
    if (!cqrState.pngDataUrl) return;
    if (!navigator.clipboard || !window.ClipboardItem || !window.isSecureContext) {
      showToast('内网 HTTP 环境浏览器限制复制图片，请长按二维码或点「下载 PNG」');
      return;
    }
    try {
      const resp = await fetch(cqrState.pngDataUrl);
      const blob = await resp.blob();
      await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
      flashCopiedButton(btnCqrCopyImg, '复制图片', '✓ 已复制图片');
      showToast('二维码图片已复制，可直接粘贴到微信/飞书');
    } catch (_) {
      showToast('浏览器不支持直接复制图片，请点击「下载 PNG」');
    }
  }

  function downloadContentQrPng() {
    if (!cqrState.pngDataUrl) return;
    const link = document.createElement('a');
    link.href = cqrState.pngDataUrl;
    link.download = cqrState.filename || 'qrcode.png';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    flashCopiedButton(btnCqrDownload, '下载 PNG', '✓ 已下载');
    showToast('已触发二维码 PNG 下载');
  }

  // File Transfer Utilities & UI
  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function formatShortTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const pad = (v) => String(v).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function getFileIcon(record) {
    const name = String(record.originalName || '').toLowerCase();
    const mime = String(record.mimeType || '').toLowerCase();
    if (/\.(ipa|apk|dmg|pkg|exe|msi)$/.test(name)) return '📦';
    if (/\.(zip|rar|7z|tar|gz|tgz|bz2)$/.test(name)) return '🗜';
    if (mime.startsWith('video/') || /\.(mp4|mov|mkv|webm|avi)$/.test(name)) return '🎬';
    if (mime.startsWith('audio/') || /\.(mp3|wav|m4a|flac|aac)$/.test(name)) return '🎵';
    if (/\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt|md|json|csv|log)$/.test(name)) return '📄';
    return '📁';
  }

  function switchTab(nextTab) {
    state.activeTab = nextTab === 'files' ? 'files' : 'text';
    const isFiles = state.activeTab === 'files';

    tabBtnText.classList.toggle('active', !isFiles);
    tabBtnText.setAttribute('aria-selected', String(!isFiles));
    tabBtnFiles.classList.toggle('active', isFiles);
    tabBtnFiles.setAttribute('aria-selected', String(isFiles));

    viewTextEl.classList.toggle('hidden', isFiles);
    viewFilesEl.classList.toggle('hidden', !isFiles);
    toolbarTextGroup.classList.toggle('hidden', isFiles);
    toolbarFilesGroup.classList.toggle('hidden', !isFiles);

    if (isFiles) {
      state.unreadFiles = false;
      tabUnreadFilesEl.classList.add('hidden');
    }
  }

  function refreshFilesUi() {
    const total = state.files.length;
    tabCountFilesEl.textContent = String(total);
    btnClearFiles.disabled = total === 0;
    const hasActiveUploads = uploadQueueEl.children.length > 0;
    uploadQueueEl.classList.toggle('hidden', !hasActiveUploads);
    filesEmptyStateEl.classList.toggle('hidden', total > 0 || hasActiveUploads);
  }

  function createFileCardElement(file) {
    const card = document.createElement('article');
    card.className = 'file-card';
    card.dataset.id = file.id;

    const visual = document.createElement('div');
    visual.className = 'file-visual' + (file.isImage ? ' clickable' : '');
    if (file.isImage) {
      const img = document.createElement('img');
      img.className = 'file-thumb-img';
      img.loading = 'lazy';
      img.src = `/api/files/${encodeURIComponent(file.id)}/preview`;
      img.alt = file.originalName;
      visual.appendChild(img);
      visual.title = '点击预览大图（手机可长按存相册）';
      visual.addEventListener('click', () => openImagePreviewModal(file));
    } else {
      visual.textContent = getFileIcon(file);
    }

    const info = document.createElement('div');
    info.className = 'file-info';
    const titleEl = document.createElement('h3');
    titleEl.className = 'file-name';
    titleEl.textContent = file.originalName;
    const metaEl = document.createElement('div');
    metaEl.className = 'file-meta';
    const fromPart = file.uploadedBy ? ` · 来自 ${file.uploadedBy}` : '';
    metaEl.textContent = `${formatBytes(file.size)}${fromPart} · ${formatShortTime(file.createdAt)}`;
    info.append(titleEl, metaEl);

    const actions = document.createElement('div');
    actions.className = 'file-actions';

    if (file.isImage) {
      const previewBtn = document.createElement('button');
      previewBtn.type = 'button';
      previewBtn.className = 'btn btn-sm btn-ghost file-preview-btn';
      previewBtn.textContent = '预览';
      previewBtn.addEventListener('click', () => openImagePreviewModal(file));
      actions.appendChild(previewBtn);
    }

    const qrBtn = document.createElement('button');
    qrBtn.type = 'button';
    qrBtn.className = 'btn btn-sm btn-secondary file-qr-btn';
    qrBtn.textContent = '二维码';
    qrBtn.addEventListener('click', () => openFileDownloadQrModal(file));

    const dlLink = document.createElement('a');
    dlLink.className = 'btn btn-sm btn-primary file-dl-btn';
    dlLink.href = `/api/files/${encodeURIComponent(file.id)}/download`;
    dlLink.setAttribute('download', file.originalName);
    dlLink.textContent = '下载';

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn-icon delete-btn';
    delBtn.title = '删除此文件';
    delBtn.setAttribute('aria-label', '删除');
    delBtn.textContent = '🗑';
    delBtn.addEventListener('click', async () => {
      if (!delBtn.dataset.confirming) {
        delBtn.dataset.confirming = '1';
        delBtn.classList.add('btn-danger-confirm');
        delBtn.textContent = '确认';
        delBtn.style.width = '48px';
        delBtn.style.fontSize = '12px';
        setTimeout(() => {
          delete delBtn.dataset.confirming;
          delBtn.classList.remove('btn-danger-confirm');
          delBtn.textContent = '🗑';
          delBtn.style.width = '';
          delBtn.style.fontSize = '';
        }, 2500);
        return;
      }
      try {
        await fetch(`/api/files/${encodeURIComponent(file.id)}?clientId=${encodeURIComponent(CLIENT_ID)}`, {
          method: 'DELETE'
        });
      } catch (_) {
        showToast('删除文件失败');
      }
    });

    actions.append(qrBtn, dlLink, delBtn);
    card.append(visual, info, actions);
    return card;
  }

  function reconcileFullFiles(nextFiles) {
    state.files = Array.isArray(nextFiles) ? nextFiles : [];
    filesListEl.innerHTML = '';
    for (const file of state.files) {
      filesListEl.appendChild(createFileCardElement(file));
    }
    refreshFilesUi();
  }

  function uploadSingleFile(file, customName) {
    const fileName = customName || file.name || 'unnamed-file';
    const maxBytes = state.maxFileSizeMb * 1024 * 1024;
    if (file.size > maxBytes) {
      showToast(`文件「${fileName}」超过 ${state.maxFileSizeMb}MB 上限`);
      return;
    }

    const row = document.createElement('div');
    row.className = 'upload-progress-card';

    const top = document.createElement('div');
    top.className = 'upload-progress-top';
    const nameEl = document.createElement('span');
    nameEl.className = 'upload-progress-name';
    nameEl.textContent = `⬆️ ${fileName}`;

    const rightGroup = document.createElement('div');
    rightGroup.style.display = 'flex';
    rightGroup.style.alignItems = 'center';
    rightGroup.style.gap = '8px';

    const metaEl = document.createElement('span');
    metaEl.className = 'upload-progress-meta';
    metaEl.textContent = `准备上传 (${formatBytes(file.size)})`;

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-sm btn-ghost';
    cancelBtn.textContent = '取消';
    rightGroup.append(metaEl, cancelBtn);
    top.append(nameEl, rightGroup);

    const track = document.createElement('div');
    track.className = 'progress-track';
    const fill = document.createElement('div');
    fill.className = 'progress-fill';
    track.appendChild(fill);
    row.append(top, track);

    uploadQueueEl.prepend(row);
    refreshFilesUi();

    const xhr = new XMLHttpRequest();
    const startTime = Date.now();
    const query =
      `?name=${encodeURIComponent(fileName)}` +
      `&type=${encodeURIComponent(file.type || '')}` +
      `&clientId=${encodeURIComponent(CLIENT_ID)}` +
      `&did=${encodeURIComponent(DEVICE_ID)}` +
      `&dh=${encodeURIComponent(DEVICE_HINT)}`;

    xhr.open('POST', `/api/files/upload${query}`, true);
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');

    cancelBtn.addEventListener('click', () => {
      xhr.abort();
    });

    xhr.upload.addEventListener('progress', (e) => {
      if (!e.lengthComputable) return;
      const pct = Math.min(100, Math.round((e.loaded / e.total) * 100));
      fill.style.width = `${pct}%`;
      const elapsedSec = Math.max(0.15, (Date.now() - startTime) / 1000);
      const speedBps = e.loaded / elapsedSec;
      metaEl.textContent = `${pct}% · ${formatBytes(e.loaded)} / ${formatBytes(e.total)} · ${formatBytes(speedBps)}/s`;
    });

    const cleanupRow = () => {
      row.remove();
      refreshFilesUi();
    };

    xhr.addEventListener('load', () => {
      cleanupRow();
      try {
        const res = JSON.parse(xhr.responseText || '{}');
        if (xhr.status >= 200 && xhr.status < 300 && res.ok && res.file) {
          if (!state.files.some((f) => f.id === res.file.id)) {
            state.files.unshift(res.file);
            filesListEl.prepend(createFileCardElement(res.file));
            refreshFilesUi();
          }
          showToast(`已上传：${res.file.originalName}`);
        } else {
          showToast((res && res.error) || `上传失败 (${xhr.status})`);
        }
      } catch (_) {
        showToast('上传响应解析失败');
      }
    });

    xhr.addEventListener('error', () => {
      cleanupRow();
      showToast(`上传失败：${fileName}`);
    });

    xhr.addEventListener('abort', () => {
      cleanupRow();
      showToast(`已取消上传：${fileName}`);
    });

    xhr.send(file);
  }

  function enqueueFiles(fileList, customNamePrefix = '') {
    const list = Array.from(fileList || []);
    if (list.length === 0) return;
    switchTab('files');
    list.forEach((file, idx) => {
      let name = file.name;
      if (customNamePrefix && (!name || name === 'image.png')) {
        const ext = (file.type && file.type.split('/')[1]) || 'png';
        const now = new Date();
        const stamp = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
        name = `${customNamePrefix}_${stamp}${list.length > 1 ? '_' + (idx + 1) : ''}.${ext}`;
      }
      uploadSingleFile(file, name);
    });
  }

  function isExternalFileDrag(e) {
    if (dragSourceId) return false;
    const types = e.dataTransfer ? Array.from(e.dataTransfer.types || []) : [];
    return types.includes('Files');
  }

  // Event Listeners
  btnAddItem.addEventListener('click', triggerAddNewItem);
  btnEmptyAdd.addEventListener('click', triggerAddNewItem);

  btnCopyAll.addEventListener('click', async () => {
    const nonEmpty = state.items.filter((it) => it.content && it.content.trim().length > 0);
    if (nonEmpty.length === 0) {
      showToast('没有可复制的内容');
      return;
    }
    const merged = nonEmpty
      .map((it, idx) => {
        const title = it.title && it.title.trim() ? `【${it.title.trim()}】\n` : nonEmpty.length > 1 ? `【#${idx + 1}】\n` : '';
        return `${title}${it.content}`;
      })
      .join('\n\n');

    const ok = await copyTextToClipboard(merged);
    if (ok) {
      flashCopiedButton(btnCopyAll, '<span aria-hidden="true">📋</span><span>复制全部</span>', '✓ 已复制全部');
      showToast(`已复制全部 (${nonEmpty.length} 项)`);
    }
  });

  btnCopyUrl.addEventListener('click', async () => {
    const ok = await copyTextToClipboard(state.lanUrl);
    if (ok) {
      flashCopiedButton(btnCopyUrl, '复制链接', '✓ 已复制');
      showToast('内网访问链接已复制');
    }
  });

  nicSelectEl.addEventListener('change', async () => {
    await loadNetworkInfo(nicSelectEl.value);
    if (cqrState.fileId) {
      const targetFile = state.files.find((f) => f.id === cqrState.fileId);
      if (targetFile) openFileDownloadQrModal(targetFile);
    }
  });

  tabBtnText.addEventListener('click', () => switchTab('text'));
  tabBtnFiles.addEventListener('click', () => switchTab('files'));

  btnPickFiles.addEventListener('click', () => filePickerInput.click());
  uploadDropzone.addEventListener('click', () => filePickerInput.click());
  uploadDropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      filePickerInput.click();
    }
  });
  filePickerInput.addEventListener('change', () => {
    if (filePickerInput.files && filePickerInput.files.length > 0) {
      enqueueFiles(filePickerInput.files);
      filePickerInput.value = '';
    }
  });

  btnClearFiles.addEventListener('click', async () => {
    if (state.files.length === 0) return;
    if (!btnClearFiles.dataset.confirming) {
      btnClearFiles.dataset.confirming = '1';
      btnClearFiles.classList.add('btn-danger-confirm');
      btnClearFiles.innerHTML = '<span>⚠️ 确认清空?</span>';
      setTimeout(() => {
        delete btnClearFiles.dataset.confirming;
        btnClearFiles.classList.remove('btn-danger-confirm');
        btnClearFiles.innerHTML = '<span aria-hidden="true">🗑</span><span>清空全部</span>';
      }, 2500);
      return;
    }
    delete btnClearFiles.dataset.confirming;
    btnClearFiles.classList.remove('btn-danger-confirm');
    btnClearFiles.innerHTML = '<span aria-hidden="true">🗑</span><span>清空全部</span>';
    try {
      await fetch(`/api/files?clientId=${encodeURIComponent(CLIENT_ID)}`, { method: 'DELETE' });
    } catch (_) {
      showToast('清空文件失败');
    }
  });

  // Global window file drag-and-drop
  window.addEventListener('dragenter', (e) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    globalDragDepth += 1;
    globalDropOverlay.classList.remove('hidden');
    uploadDropzone.classList.add('drag-active');
  });

  window.addEventListener('dragover', (e) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });

  window.addEventListener('dragleave', (e) => {
    if (!isExternalFileDrag(e)) return;
    globalDragDepth = Math.max(0, globalDragDepth - 1);
    if (globalDragDepth === 0) {
      globalDropOverlay.classList.add('hidden');
      uploadDropzone.classList.remove('drag-active');
    }
  });

  window.addEventListener('drop', (e) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    globalDragDepth = 0;
    globalDropOverlay.classList.add('hidden');
    uploadDropzone.classList.remove('drag-active');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      enqueueFiles(e.dataTransfer.files);
    }
  });

  // Paste screenshot / clipboard file anywhere
  document.addEventListener('paste', (e) => {
    const cd = e.clipboardData;
    if (!cd || !cd.files || cd.files.length === 0) return;
    const active = document.activeElement;
    const isTextField = active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT');
    const hasPlainText = Boolean(cd.getData('text/plain'));
    if (isTextField && hasPlainText) return;
    e.preventDefault();
    enqueueFiles(cd.files, '剪贴板截图');
  });

  btnCloseImgPreview.addEventListener('click', closeImagePreviewModal);
  imgPreviewOverlay.addEventListener('click', (e) => {
    if (e.target === imgPreviewOverlay) closeImagePreviewModal();
  });
  btnImgPreviewQr.addEventListener('click', () => {
    if (!previewingFile) return;
    const target = previewingFile;
    closeImagePreviewModal();
    openFileDownloadQrModal(target);
  });
  btnImgPreviewCopy.addEventListener('click', copyPreviewImageToClipboard);

  btnOpenQr.addEventListener('click', () => toggleMobileQrModal(true));
  btnCloseQr.addEventListener('click', () => toggleMobileQrModal(false));
  qrBackdropEl.addEventListener('click', () => toggleMobileQrModal(false));

  connStatusEl.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleDevicesPopover();
  });
  document.addEventListener('click', (e) => {
    if (
      devicesPopoverEl &&
      !devicesPopoverEl.classList.contains('hidden') &&
      presenceWrapEl &&
      !presenceWrapEl.contains(e.target)
    ) {
      toggleDevicesPopover(false);
    }
  });

  btnCloseCqr.addEventListener('click', closeContentQrModal);
  cqrOverlayEl.addEventListener('click', (e) => {
    if (e.target === cqrOverlayEl) closeContentQrModal();
  });
  btnCqrCopyImg.addEventListener('click', copyContentQrImage);
  btnCqrDownload.addEventListener('click', downloadContentQrPng);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!cqrOverlayEl.classList.contains('hidden')) closeContentQrModal();
      if (!imgPreviewOverlay.classList.contains('hidden')) closeImagePreviewModal();
      if (devicesPopoverEl && !devicesPopoverEl.classList.contains('hidden')) toggleDevicesPopover(false);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'state:sync' }));
      } else {
        connectWebSocket();
      }
    }
  });

  window.addEventListener('online', () => connectWebSocket());
  window.addEventListener('pagehide', () => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.close(1000, 'Page hidden');
  });

  // Initialize
  loadNetworkInfo();
  connectWebSocket();
})();
