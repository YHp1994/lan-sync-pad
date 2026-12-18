const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_DATA_DIR = path.join(__dirname, '..', 'data');

const SAFE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/bmp'
]);

const EXT_TO_IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp'
};

function generateFileId() {
  return 'file_' + crypto.randomBytes(6).toString('hex');
}

function sanitizeOriginalName(name) {
  const base = path.basename(String(name || 'unnamed-file')).replace(/[\x00-\x1f\x7f]/g, '').trim();
  return (base || 'unnamed-file').slice(0, 220);
}

function extractSafeExt(originalName) {
  const ext = path.extname(originalName).toLowerCase();
  return /^\.[a-z0-9]{1,12}$/.test(ext) ? ext : '';
}

function resolveMimeAndImageFlag(rawMime, ext) {
  const normalized = String(rawMime || '').split(';')[0].trim().toLowerCase();
  if (SAFE_IMAGE_MIMES.has(normalized)) {
    return { mimeType: normalized === 'image/jpg' ? 'image/jpeg' : normalized, isImage: true };
  }
  if (EXT_TO_IMAGE_MIME[ext]) {
    return { mimeType: EXT_TO_IMAGE_MIME[ext], isImage: true };
  }
  return {
    mimeType: normalized && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(normalized) ? normalized : 'application/octet-stream',
    isImage: false
  };
}

function createFileStore(options = {}) {
  const dataDir = options.dataDir || (process.env.DATA_FILE ? path.dirname(process.env.DATA_FILE) : DEFAULT_DATA_DIR);
  const metaFile = options.metaFile || path.join(dataDir, 'files-meta.json');
  const uploadsDir = options.uploadsDir || path.join(dataDir, 'uploads');

  let state = { files: [], updatedAt: Date.now() };

  function saveMetaSync() {
    fs.mkdirSync(dataDir, { recursive: true });
    state.updatedAt = Date.now();
    const tmp = `${metaFile}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, metaFile);
  }

  function safeUnlink(targetPath) {
    try {
      if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
    } catch (_) {}
  }

  function initAndReconcile() {
    fs.mkdirSync(uploadsDir, { recursive: true });
    // Clean leftover partial upload temp files
    for (const entry of fs.readdirSync(uploadsDir)) {
      if (entry.endsWith('.part')) {
        safeUnlink(path.join(uploadsDir, entry));
      }
    }

    if (fs.existsSync(metaFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
        if (parsed && Array.isArray(parsed.files)) {
          const validFiles = parsed.files.filter((f) => {
            if (!f || !f.id || !f.storedName) return false;
            const diskPath = path.join(uploadsDir, path.basename(f.storedName));
            return fs.existsSync(diskPath);
          });
          state = { files: validFiles, updatedAt: Number(parsed.updatedAt) || Date.now() };
          if (validFiles.length !== parsed.files.length) saveMetaSync();
          return;
        }
      } catch (err) {
        console.warn('[file-store] Failed to parse files-meta.json:', err.message);
      }
    }
    saveMetaSync();
  }

  initAndReconcile();

  return {
    getFiles() {
      return state.files;
    },
    getFileWithDiskPath(id) {
      const record = state.files.find((f) => f.id === id);
      if (!record) return null;
      const diskPath = path.join(uploadsDir, path.basename(record.storedName));
      if (!fs.existsSync(diskPath)) return null;
      return { record, diskPath };
    },
    createUploadSlot({ originalName, mimeType }) {
      fs.mkdirSync(uploadsDir, { recursive: true });
      const id = generateFileId();
      const cleanName = sanitizeOriginalName(originalName);
      const ext = extractSafeExt(cleanName);
      const { mimeType: safeMime, isImage } = resolveMimeAndImageFlag(mimeType, ext);
      const storedName = `${id}${ext}`;
      return {
        id,
        originalName: cleanName,
        storedName,
        mimeType: safeMime,
        isImage,
        partPath: path.join(uploadsDir, `${storedName}.part`),
        finalPath: path.join(uploadsDir, storedName)
      };
    },
    commitUpload(slot, actualSize, uploadedBy = '') {
      fs.renameSync(slot.partPath, slot.finalPath);
      const record = {
        id: slot.id,
        originalName: slot.originalName,
        storedName: slot.storedName,
        mimeType: slot.mimeType,
        size: actualSize,
        isImage: slot.isImage,
        uploadedBy: String(uploadedBy || '').slice(0, 60),
        createdAt: Date.now()
      };
      state.files.unshift(record);
      saveMetaSync();
      return record;
    },
    abortUpload(slot) {
      if (slot && slot.partPath) safeUnlink(slot.partPath);
    },
    deleteFile(id) {
      const idx = state.files.findIndex((f) => f.id === id);
      if (idx === -1) return false;
      const [removed] = state.files.splice(idx, 1);
      safeUnlink(path.join(uploadsDir, path.basename(removed.storedName)));
      saveMetaSync();
      return true;
    },
    clearAllFiles() {
      const count = state.files.length;
      for (const f of state.files) {
        safeUnlink(path.join(uploadsDir, path.basename(f.storedName)));
      }
      state.files = [];
      saveMetaSync();
      return count;
    }
  };
}

module.exports = { createFileStore };
