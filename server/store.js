const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_DATA_FILE = path.join(__dirname, '..', 'data', 'pad-data.json');

function generateId() {
  return 'item_' + crypto.randomBytes(5).toString('hex');
}

function createDefaultItems() {
  const now = Date.now();
  return [
    {
      id: generateId(),
      title: '常用文本 / 链接',
      content: '在 PC 或手机修改此处内容，局域网内所有打开页面的设备都会毫秒级同步，点击下方「一键复制」即可使用。',
      updatedAt: now
    },
    {
      id: generateId(),
      title: '临时账号 / 调试参数',
      content: '',
      updatedAt: now
    }
  ];
}

function createStore(customFilePath) {
  const dataFile = customFilePath || process.env.DATA_FILE || DEFAULT_DATA_FILE;
  const dataDir = path.dirname(dataFile);
  let state = { items: [], updatedAt: Date.now() };
  let saveTimer = null;
  let dirty = false;

  function ensureLoaded() {
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(dataFile)) {
      try {
        const raw = fs.readFileSync(dataFile, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.items)) {
          state = {
            items: parsed.items.map((item) => ({
              id: String(item.id || generateId()),
              title: typeof item.title === 'string' ? item.title.slice(0, 200) : '',
              content: typeof item.content === 'string' ? item.content : '',
              updatedAt: Number(item.updatedAt) || Date.now()
            })),
            updatedAt: Number(parsed.updatedAt) || Date.now()
          };
          return;
        }
      } catch (err) {
        console.warn('[store] Failed to parse existing data file, backing up:', err.message);
        try {
          fs.copyFileSync(dataFile, `${dataFile}.corrupt.${Date.now()}`);
        } catch (_) {}
      }
    }
    state = { items: createDefaultItems(), updatedAt: Date.now() };
    flushSync();
  }

  function flushSync() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    fs.mkdirSync(dataDir, { recursive: true });
    const tmpFile = `${dataFile}.tmp.${process.pid}`;
    fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpFile, dataFile);
    dirty = false;
  }

  function scheduleSave() {
    dirty = true;
    state.updatedAt = Date.now();
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        flushSync();
      } catch (err) {
        console.error('[store] Failed to save data:', err.message);
      }
    }, 180);
  }

  ensureLoaded();

  return {
    getState() {
      return state;
    },
    addItem({ title = '', content = '' } = {}) {
      const item = {
        id: generateId(),
        title: String(title).slice(0, 200),
        content: String(content),
        updatedAt: Date.now()
      };
      state.items.push(item);
      scheduleSave();
      return item;
    },
    updateItem(id, patch = {}) {
      const target = state.items.find((it) => it.id === id);
      if (!target) return null;
      if (typeof patch.title === 'string') target.title = patch.title.slice(0, 200);
      if (typeof patch.content === 'string') target.content = patch.content;
      target.updatedAt = Date.now();
      scheduleSave();
      return target;
    },
    deleteItem(id) {
      const idx = state.items.findIndex((it) => it.id === id);
      if (idx === -1) return false;
      state.items.splice(idx, 1);
      scheduleSave();
      return true;
    },
    reorderItems(orderedIds = []) {
      if (!Array.isArray(orderedIds)) return state.items;
      const map = new Map(state.items.map((it) => [it.id, it]));
      const next = [];
      for (const id of orderedIds) {
        if (map.has(id)) {
          next.push(map.get(id));
          map.delete(id);
        }
      }
      for (const remaining of map.values()) next.push(remaining);
      state.items = next;
      scheduleSave();
      return state.items;
    },
    flushIfDirty() {
      if (dirty) flushSync();
    }
  };
}

module.exports = { createStore };
