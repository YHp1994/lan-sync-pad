const os = require('node:os');
const QRCode = require('qrcode');

function isPrivateLanIp(ip) {
  if (ip.startsWith('192.168.')) return true;
  if (ip.startsWith('10.')) return true;
  const match172 = ip.match(/^172\.(\d+)\./);
  if (match172) {
    const second = Number(match172[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

function isIgnoredIp(ip) {
  // Ignore link-local APIPA (169.254.x.x) and proxy benchmark/fake-ip TUN gateway (198.18.x.x / 198.19.x.x)
  return ip.startsWith('169.254.') || ip.startsWith('198.18.') || ip.startsWith('198.19.');
}

function isVirtualInterface(name) {
  return /^(utun|tun|tap|ppp|bridge|awdl|llw|veth|docker|br-|vmnet|vboxnet)/i.test(name);
}

function scoreCandidate(iface, ip) {
  let score = 0;
  const virtual = isVirtualInterface(iface);
  if (!virtual) score += 50;
  if (/^(en0|en1|eth0|wlan0|wi-fi|wlan)/i.test(iface)) score += 30;
  if (ip.startsWith('192.168.')) score += 25;
  else if (ip.startsWith('10.')) score += 20;
  else if (isPrivateLanIp(ip)) score += 15;
  else if (ip.startsWith('100.')) score += 5; // Tailscale / CGNAT
  return score;
}

function getLanCandidates(port) {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      const isV4 = entry.family === 'IPv4' || entry.family === 4;
      if (!isV4 || entry.internal) continue;
      if (isIgnoredIp(entry.address)) continue;

      const virtual = isVirtualInterface(name);
      const label = virtual
        ? `${entry.address} (${name} · 虚拟网卡)`
        : `${entry.address} (${name} · 局域网)`;

      candidates.push({
        iface: name,
        ip: entry.address,
        url: `http://${entry.address}:${port}`,
        isVirtual: virtual,
        label,
        score: scoreCandidate(name, entry.address)
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

async function buildNetworkInfo(port, preferredIp) {
  const candidates = getLanCandidates(port);
  const selected =
    candidates.find((c) => c.ip === preferredIp) ||
    candidates[0] || {
      iface: 'lo0',
      ip: '127.0.0.1',
      url: `http://127.0.0.1:${port}`,
      isVirtual: false,
      label: '127.0.0.1 (仅本机)'
    };

  const qrSvg = await QRCode.toString(selected.url, {
    type: 'svg',
    margin: 1,
    width: 220,
    color: {
      dark: '#0f172a',
      light: '#ffffff'
    }
  });

  return {
    port,
    primaryUrl: selected.url,
    selectedIp: selected.ip,
    candidates: candidates.map(({ iface, ip, url, isVirtual, label }) => ({
      iface,
      ip,
      url,
      isVirtual,
      label
    })),
    qrSvg
  };
}

async function generateContentQr(text) {
  if (typeof text !== 'string' || text.length === 0) {
    const err = new Error('二维码内容不能为空');
    err.statusCode = 400;
    throw err;
  }

  const byteLen = Buffer.byteLength(text, 'utf8');
  if (byteLen > 2900) {
    const err = new Error(`内容过长（当前 ${byteLen} 字节，二维码上限约 2900 字节），请精简后再生成`);
    err.statusCode = 400;
    throw err;
  }

  const errorCorrectionLevel = byteLen <= 600 ? 'M' : 'L';
  const qrOptions = {
    errorCorrectionLevel,
    margin: 2,
    width: 600,
    color: {
      dark: '#0f172a',
      light: '#ffffff'
    }
  };

  const pngDataUrl = await QRCode.toDataURL(text, qrOptions);
  return {
    pngDataUrl,
    byteLen,
    errorCorrectionLevel
  };
}

module.exports = { getLanCandidates, buildNetworkInfo, generateContentQr };
