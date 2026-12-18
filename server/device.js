const os = require('node:os');

function getHostIpSet() {
  const set = new Set(['127.0.0.1', '::1', 'localhost']);
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (entry && entry.address) set.add(entry.address);
    }
  }
  return set;
}

function normalizeRemoteIp(rawAddress = '') {
  const addr = String(rawAddress || '').trim();
  if (!addr) return '未知 IP';
  if (addr === '::1') return '127.0.0.1';
  if (addr.startsWith('::ffff:')) return addr.slice(7);
  return addr;
}

function parseBrowserName(ua = '') {
  if (/MicroMessenger\//i.test(ua)) return '微信';
  if (/Lark\/|Feishu\//i.test(ua)) return '飞书';
  if (/DingTalk\//i.test(ua)) return '钉钉';
  if (/EdgA?\/|EdgiOS\//i.test(ua)) return 'Edge';
  if (/OPR\/|OPT\//i.test(ua)) return 'Opera';
  if (/Firefox\/|FxiOS\//i.test(ua)) return 'Firefox';
  if (/CriOS\/|Chrome\//i.test(ua) && !/Chromium/i.test(ua)) return 'Chrome';
  if (/Safari\//i.test(ua) && !/Chrome\/|Chromium\//i.test(ua)) return 'Safari';
  return '浏览器';
}

function parseDeviceKind(ua = '', hint = '') {
  const lowerHint = String(hint || '').toLowerCase();
  if (lowerHint === 'ipad' || /iPad/i.test(ua)) {
    return { kind: 'ipad', icon: '📲', name: 'iPad' };
  }
  if (/iPhone|iPod/i.test(ua)) {
    return { kind: 'iphone', icon: '📱', name: 'iPhone' };
  }
  if (/Android/i.test(ua)) {
    const isTablet = !/Mobile/i.test(ua);
    const modelMatch = ua.match(/Android\s+[\d.]+;\s*([^;)]+?)(?:\s+Build\/|\))/i);
    const rawModel = modelMatch ? modelMatch[1].trim() : '';
    const cleanModel = rawModel && !/^(K|wv|Linux|U)$/i.test(rawModel) ? rawModel.slice(0, 24) : '';
    return {
      kind: 'android',
      icon: '🤖',
      name: cleanModel ? `Android (${cleanModel})` : isTablet ? 'Android 平板' : 'Android'
    };
  }
  if (/Macintosh|Mac OS X/i.test(ua)) {
    return { kind: 'mac', icon: '💻', name: 'Mac' };
  }
  if (/Windows NT/i.test(ua)) {
    return { kind: 'windows', icon: '🖥', name: 'Windows' };
  }
  if (/Linux/i.test(ua)) {
    return { kind: 'linux', icon: '🐧', name: 'Linux' };
  }
  return { kind: 'other', icon: '🌐', name: '其他设备' };
}

function inspectClientDevice(req, queryParams) {
  const ua = String(req.headers['user-agent'] || '');
  const hint = queryParams ? queryParams.get('dh') || '' : '';
  const ip = normalizeRemoteIp(req.socket && req.socket.remoteAddress);
  const hostIps = getHostIpSet();
  const isHost = hostIps.has(ip);
  const dev = parseDeviceKind(ua, hint);
  const browser = parseBrowserName(ua);

  // Group by physical machine (all local host origins merge into one host device; remote LAN devices group by LAN IP + OS kind)
  const deviceKey = isHost ? `host_${dev.kind}` : `lan_${ip}_${dev.kind}`;

  return {
    deviceKey,
    kind: dev.kind,
    icon: dev.icon,
    name: dev.name,
    browser,
    ip,
    isHost
  };
}

function aggregateOnlineDevices(wsClients, openStateValue) {
  const map = new Map();
  for (const client of wsClients) {
    if (client.readyState !== openStateValue) continue;
    const info = client.deviceInfo || {
      deviceKey: client.cid || 'unknown',
      kind: 'other',
      icon: '🌐',
      name: '未知设备',
      browser: '浏览器',
      ip: '',
      isHost: false
    };

    const existing = map.get(info.deviceKey);
    if (existing) {
      existing.tabCount += 1;
      existing.browsers.add(info.browser);
      if (existing.ip === '127.0.0.1' && info.ip && info.ip !== '127.0.0.1') {
        existing.ip = info.ip;
      }
    } else {
      map.set(info.deviceKey, {
        deviceKey: info.deviceKey,
        kind: info.kind,
        icon: info.icon,
        name: info.name,
        browsers: new Set([info.browser]),
        ip: info.ip,
        isHost: info.isHost,
        tabCount: 1
      });
    }
  }

  return Array.from(map.values()).map((entry) => ({
    deviceKey: entry.deviceKey,
    kind: entry.kind,
    icon: entry.icon,
    name: entry.name,
    browser: Array.from(entry.browsers).join(' / '),
    ip: entry.ip,
    isHost: entry.isHost,
    tabCount: entry.tabCount
  }));
}

module.exports = { inspectClientDevice, aggregateOnlineDevices };
