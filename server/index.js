const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer, WebSocket } = require('ws');
const { createStore } = require('./store');
const { createFileStore } = require('./file-store');
const { inspectClientDevice, aggregateOnlineDevices } = require('./device');
const { getLanCandidates, buildNetworkInfo, generateContentQr } = require('./network');

const PORT = Number(process.env.PORT) || 3210;
const HOST = process.env.HOST || '0.0.0.0';
const MAX_FILE_SIZE_MB = Number(process.env.MAX_FILE_SIZE_MB) || 2048;
const MAX_FILE_SIZE = MAX_FILE_SIZE_MB * 1024 * 1024;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const store = createStore();
const fileStore = createFileStore();

function buildContentDisposition(dispositionType, originalName) {
  const asciiFallback =
    String(originalName || 'file')
      .replace(/[^\x20-\x7e]/g, '_')
      .replace(/["\\]/g, '_') || 'file';
  const encoded = encodeURIComponent(String(originalName || 'file')).replace(
    /['()*]/g,
    (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase()
  );
  return `${dispositionType}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function isInlineSafeMime(record) {
  if (record.isImage) return true;
  return /^(video\/|audio\/|application\/pdf$|text\/plain$)/i.test(record.mimeType || '');
}

function handleStreamingUpload(req, res, urlObj) {
  const declaredLen = Number(req.headers['content-length'] || 0);
  if (declaredLen > MAX_FILE_SIZE) {
    sendJson(res, 413, { ok: false, error: `文件大小超过上限 (${MAX_FILE_SIZE_MB} MB)` });
    req.resume();
    return;
  }

  const originalName = urlObj.searchParams.get('name') || 'unnamed-file';
  const mimeType = urlObj.searchParams.get('type') || req.headers['content-type'] || '';
  const clientId = urlObj.searchParams.get('clientId') || '';
  const slot = fileStore.createUploadSlot({ originalName, mimeType });
  const writeStream = fs.createWriteStream(slot.partPath);

  let receivedBytes = 0;
  let finished = false;

  const failAndCleanup = (statusCode, message) => {
    if (finished) return;
    finished = true;
    req.unpipe(writeStream);
    writeStream.destroy();
    fileStore.abortUpload(slot);
    if (!res.headersSent) {
      sendJson(res, statusCode, { ok: false, error: message });
    }
  };

  req.on('data', (chunk) => {
    receivedBytes += chunk.length;
    if (receivedBytes > MAX_FILE_SIZE) {
      failAndCleanup(413, `文件大小超过上限 (${MAX_FILE_SIZE_MB} MB)`);
      req.destroy();
    }
  });

  req.on('aborted', () => failAndCleanup(499, 'Upload aborted'));
  req.on('error', (err) => failAndCleanup(500, err.message));
  writeStream.on('error', (err) => failAndCleanup(500, err.message));

  writeStream.on('finish', () => {
    if (finished) return;
    if (!req.complete) {
      failAndCleanup(499, 'Incomplete upload stream');
      return;
    }
    finished = true;
    try {
      const uploader = inspectClientDevice(req, urlObj.searchParams);
      const uploadedBy = `${uploader.icon} ${uploader.name}`;
      const record = fileStore.commitUpload(slot, receivedBytes, uploadedBy);
      broadcast({ type: 'file:add', file: record, clientId });
      sendJson(res, 200, { ok: true, file: record });
    } catch (err) {
      fileStore.abortUpload(slot);
      sendJson(res, 500, { ok: false, error: err.message });
    }
  });

  req.pipe(writeStream);
}

function serveUploadedFile(req, res, fileId, mode) {
  const found = fileStore.getFileWithDiskPath(fileId);
  if (!found) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('File Not Found');
    return;
  }

  const { record, diskPath } = found;
  const stat = fs.statSync(diskPath);
  const total = stat.size;
  const allowInline = mode === 'preview' && isInlineSafeMime(record);
  const disposition = buildContentDisposition(allowInline ? 'inline' : 'attachment', record.originalName);
  const contentType = allowInline ? record.mimeType : 'application/octet-stream';

  const baseHeaders = {
    'Content-Type': contentType,
    'Content-Disposition': disposition,
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=3600'
  };

  const rangeHeader = req.headers.range;
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    const start = match[1] ? parseInt(match[1], 10) : 0;
    const end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;
    if (start >= total || start > end || start < 0) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }

    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': end - start + 1
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(diskPath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, { ...baseHeaders, 'Content-Length': total });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(diskPath).pipe(res);
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(reqPath, res) {
  const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
  const normalized = path.normalize(cleanPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, normalized);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500, {
        'Content-Type': 'text/plain; charset=utf-8'
      });
      res.end(err.code === 'ENOENT' ? 'Not Found' : 'Internal Server Error');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(content);
  });
}

let wss = null;

function getPresenceSnapshot() {
  if (!wss) return { onlineCount: 0, onlineDevices: [] };
  const onlineDevices = aggregateOnlineDevices(wss.clients, WebSocket.OPEN);
  return {
    onlineCount: onlineDevices.length,
    onlineDevices
  };
}

function getOnlineCount() {
  return getPresenceSnapshot().onlineCount;
}

function broadcast(payload) {
  if (!wss) return;
  const data = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(data);
    }
  }
}

function applyAction(msg) {
  if (!msg || typeof msg.type !== 'string') return null;
  const { type, clientId = '', requestId = '' } = msg;

  if (type === 'item:add') {
    const item = store.addItem({ title: msg.title || '', content: msg.content || '' });
    const event = { type: 'item:add', item, clientId, requestId };
    broadcast(event);
    return event;
  }

  if (type === 'item:update' && msg.id) {
    const patch = {};
    if (typeof msg.title === 'string') patch.title = msg.title;
    if (typeof msg.content === 'string') patch.content = msg.content;
    const item = store.updateItem(msg.id, patch);
    if (!item) return null;
    const event = { type: 'item:update', item, fields: Object.keys(patch), clientId, requestId };
    broadcast(event);
    return event;
  }

  if (type === 'item:delete' && msg.id) {
    const ok = store.deleteItem(msg.id);
    if (!ok) return null;
    const event = { type: 'item:delete', id: msg.id, clientId, requestId };
    broadcast(event);
    return event;
  }

  if (type === 'item:reorder' && Array.isArray(msg.orderedIds)) {
    const items = store.reorderItems(msg.orderedIds);
    const event = {
      type: 'item:reorder',
      orderedIds: items.map((it) => it.id),
      clientId,
      requestId
    };
    broadcast(event);
    return event;
  }

  return null;
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'GET' && urlObj.pathname === '/api/info') {
      const preferredIp = urlObj.searchParams.get('ip') || undefined;
      const info = await buildNetworkInfo(PORT, preferredIp);
      sendJson(res, 200, { ...info, ...getPresenceSnapshot() });
      return;
    }

    if (req.method === 'GET' && urlObj.pathname === '/api/state') {
      sendJson(res, 200, {
        ...store.getState(),
        files: fileStore.getFiles(),
        maxFileSizeMb: MAX_FILE_SIZE_MB,
        ...getPresenceSnapshot()
      });
      return;
    }

    if (req.method === 'POST' && urlObj.pathname === '/api/files/upload') {
      handleStreamingUpload(req, res, urlObj);
      return;
    }

    const fileRouteMatch = /^\/api\/files\/([a-zA-Z0-9_-]+)(?:\/(download|preview))?$/.exec(urlObj.pathname);
    if (fileRouteMatch) {
      const [, fileId, subAction] = fileRouteMatch;
      if ((req.method === 'GET' || req.method === 'HEAD') && (subAction === 'download' || subAction === 'preview')) {
        serveUploadedFile(req, res, fileId, subAction);
        return;
      }
      if (req.method === 'DELETE' && !subAction) {
        const clientId = urlObj.searchParams.get('clientId') || '';
        const deleted = fileStore.deleteFile(fileId);
        if (!deleted) {
          sendJson(res, 404, { ok: false, error: '文件不存在或已删除' });
          return;
        }
        broadcast({ type: 'file:delete', id: fileId, clientId });
        sendJson(res, 200, { ok: true, id: fileId });
        return;
      }
    }

    if (req.method === 'DELETE' && urlObj.pathname === '/api/files') {
      const clientId = urlObj.searchParams.get('clientId') || '';
      const count = fileStore.clearAllFiles();
      broadcast({ type: 'file:clear', count, clientId });
      sendJson(res, 200, { ok: true, count });
      return;
    }

    if (req.method === 'POST' && urlObj.pathname === '/api/action') {
      const body = await readJsonBody(req);
      const result = applyAction(body);
      if (!result) {
        sendJson(res, 400, { ok: false, error: 'Invalid action or item not found' });
        return;
      }
      sendJson(res, 200, { ok: true, result });
      return;
    }

    if (req.method === 'POST' && urlObj.pathname === '/api/qrcode') {
      const body = await readJsonBody(req);
      try {
        const qr = await generateContentQr(body.text);
        sendJson(res, 200, { ok: true, ...qr });
      } catch (qrErr) {
        sendJson(res, qrErr.statusCode || 400, { ok: false, error: qrErr.message });
      }
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(urlObj.pathname, res);
      return;
    }

    res.writeHead(405);
    res.end('Method Not Allowed');
  } catch (err) {
    console.error('[http] Request error:', err);
    sendJson(res, 500, { ok: false, error: err.message });
  }
});

server.requestTimeout = 0;
server.headersTimeout = 60000;

wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const reqUrl = new URL(req.url, 'http://localhost');
  const cid = reqUrl.searchParams.get('cid') || '';
  ws.cid = cid;
  ws.deviceInfo = inspectClientDevice(req, reqUrl.searchParams);
  ws.isAlive = true;

  if (cid) {
    for (const client of wss.clients) {
      if (client !== ws && client.cid === cid && client.readyState === WebSocket.OPEN) {
        client.close(1000, 'Replaced by newer connection');
      }
    }
  }

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  const current = store.getState();
  const presence = getPresenceSnapshot();
  ws.send(
    JSON.stringify({
      type: 'state:init',
      items: current.items,
      files: fileStore.getFiles(),
      maxFileSizeMb: MAX_FILE_SIZE_MB,
      updatedAt: current.updatedAt,
      selfDeviceKey: ws.deviceInfo.deviceKey,
      ...presence
    })
  );
  broadcast({ type: 'presence:update', ...presence });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'state:sync') {
        const latest = store.getState();
        ws.send(
          JSON.stringify({
            type: 'state:init',
            items: latest.items,
            files: fileStore.getFiles(),
            maxFileSizeMb: MAX_FILE_SIZE_MB,
            updatedAt: latest.updatedAt,
            selfDeviceKey: ws.deviceInfo.deviceKey,
            ...getPresenceSnapshot()
          })
        );
        return;
      }
      applyAction(msg);
    } catch (err) {
      console.warn('[ws] Invalid message:', err.message);
    }
  });

  ws.on('close', () => {
    broadcast({ type: 'presence:update', ...getPresenceSnapshot() });
  });
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

function shutdown() {
  clearInterval(heartbeat);
  store.flushIfDirty();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, HOST, () => {
  const candidates = getLanCandidates(PORT);
  console.log('\n=================================================');
  console.log('  🚀 LAN Sync Pad 已启动 (双向实时同步 + 一键复制)');
  console.log(`  💻 本机访问:   http://localhost:${PORT}`);
  if (candidates.length > 0) {
    candidates.forEach((c, i) => {
      const tag = i === 0 ? '📱 内网推荐' : '🌐 备选地址';
      console.log(`  ${tag}:   ${c.url}  [${c.iface}]`);
    });
  } else {
    console.log('  ⚠️ 未检测到局域网网卡，当前仅支持本机访问');
  }
  console.log('=================================================\n');
});
