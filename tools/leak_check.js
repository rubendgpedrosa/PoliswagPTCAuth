'use strict';

const $ = (id) => document.getElementById(id);

function parseBrands(value) {
  const brands = [];
  const re = /"([^"]+)";v="([^"]*)"/g;
  let match;
  while ((match = re.exec(String(value || '')))) brands.push(match[1]);
  return brands;
}

function unquote(value) {
  const match = /^\s*"([^"]*)"\s*$/.exec(String(value || ''));
  return match ? match[1] : String(value || '').trim();
}

async function collectEnvironment() {
  const uaData = navigator.userAgentData;
  let high = {};
  if (uaData && typeof uaData.getHighEntropyValues === 'function') {
    try {
      high = await uaData.getHighEntropyValues([
        'model', 'platformVersion', 'architecture', 'bitness',
        'fullVersionList', 'uaFullVersion', 'wow64', 'formFactors',
      ]);
    } catch {}
  }
  let webgl = null;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      webgl = {
        vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
        renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      };
    }
  } catch {}
  let timezone = '';
  try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch {}
  return {
    ua: navigator.userAgent,
    brands: uaData && Array.isArray(uaData.brands) ? uaData.brands.map((b) => b.brand) : [],
    mobile: uaData && typeof uaData.mobile === 'boolean' ? uaData.mobile : null,
    platform: (uaData && uaData.platform) || navigator.platform || '',
    fullBrands: high && Array.isArray(high.fullVersionList)
      ? high.fullVersionList.map((b) => ({ brand: b.brand, version: b.version, fullVersion: b.fullVersion }))
      : [],
    model: (high && high.model) || '',
    platformVersion: (high && high.platformVersion) || '',
    architecture: (high && high.architecture) || '',
    bitness: (high && high.bitness) || '',
    uaFullVersion: (high && high.uaFullVersion) || '',
    formFactors: (high && high.formFactors) || [],
    webdriver: navigator.webdriver === true,
    hasChrome: typeof window.chrome !== 'undefined',
    languages: Array.isArray(navigator.languages) ? [...navigator.languages] : [],
    language: navigator.language || '',
    timezone,
    screen: { width: screen.width, height: screen.height, dpr: window.devicePixelRatio || 1 },
    inner: { width: window.innerWidth, height: window.innerHeight },
    outer: { width: window.outerWidth, height: window.outerHeight },
    maxTouchPoints: typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0,
    hardwareConcurrency: typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 0,
    deviceMemory: typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory : null,
    plugins: navigator.plugins ? navigator.plugins.length : 0,
    webgl,
    visibility: document.visibilityState || '',
    focused: typeof document.hasFocus === 'function' ? document.hasFocus() : null,
  };
}

function candidateAddress(candidate) {
  if (!candidate || !candidate.candidate) return '';
  if (candidate.address) return candidate.address;
  const parts = String(candidate.candidate).split(/\s+/);
  // candidate:<foundation> <component> <protocol> <priority> <address> <port> typ ...
  return parts.length > 4 ? parts[4] : '';
}

function isPrivateAddress(address) {
  if (!address || address.endsWith('.local')) return false;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 169 && b === 254) || a === 127;
  }
  const low = address.toLowerCase();
  return low === '::1' || low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe80');
}

function collectRtcCandidates(stun) {
  return new Promise((resolve) => {
    if (typeof RTCPeerConnection !== 'function') {
      resolve({ supported: false, candidates: [], error: 'RTCPeerConnection unavailable' });
      return;
    }
    const pc = new RTCPeerConnection(stun ? { iceServers: [{ urls: stun }] } : {});
    const candidates = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      try { pc.close(); } catch {}
      resolve({ supported: true, candidates, error: '' });
    };
    const timer = setTimeout(finish, 4500);
    pc.onicecandidate = (event) => {
      if (!event.candidate) {
        clearTimeout(timer);
        finish();
        return;
      }
      const c = event.candidate;
      candidates.push({
        candidate: c.candidate,
        type: c.type || '',
        protocol: c.protocol || '',
        address: candidateAddress(c),
        port: c.port || null,
      });
    };
    try {
      pc.createDataChannel('check');
      pc.createOffer().then((offer) => pc.setLocalDescription(offer)).catch((err) => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        try { pc.close(); } catch {}
        resolve({ supported: true, candidates, error: String(err && err.message ? err.message : err) });
      });
    } catch (err) {
      clearTimeout(timer);
      settled = true;
      try { pc.close(); } catch {}
      resolve({ supported: true, candidates, error: String(err && err.message ? err.message : err) });
    }
  });
}

function compareHeaders(snapshot, echo) {
  const warnings = [];
  if (!echo || !echo.headers) return warnings;
  const h = echo.headers;
  if (h['user-agent'] && h['user-agent'] !== snapshot.ua) {
    warnings.push('HTTP User-Agent differs from navigator.userAgent');
  }
  if (h['sec-ch-ua'] && snapshot.brands.length > 0) {
    const headerBrands = parseBrands(h['sec-ch-ua']).sort().join('|');
    const jsBrands = snapshot.brands.map(String).sort().join('|');
    if (headerBrands !== jsBrands) warnings.push('Sec-CH-UA brands differ from navigator.userAgentData.brands');
  }
  if (h['sec-ch-ua-mobile'] !== undefined && typeof snapshot.mobile === 'boolean') {
    if (h['sec-ch-ua-mobile'].trim() !== (snapshot.mobile ? '?1' : '?0')) {
      warnings.push('Sec-CH-UA-Mobile differs from navigator.userAgentData.mobile');
    }
  }
  if (h['sec-ch-ua-platform'] && snapshot.platform) {
    if (unquote(h['sec-ch-ua-platform']) !== String(snapshot.platform)) {
      warnings.push('Sec-CH-UA-Platform differs from navigator.userAgentData.platform');
    }
  }
  if (h['accept-language']) {
    const headerPrimary = String(h['accept-language']).split(',')[0].trim().split('-')[0].toLowerCase();
    const jsPrimary = String(snapshot.language || '').split('-')[0].toLowerCase();
    if (headerPrimary && jsPrimary && headerPrimary !== jsPrimary) {
      warnings.push('Accept-Language primary language differs from navigator.language');
    }
  }
  return warnings;
}

function analyzeRtc(snapshot, echo, rtc) {
  const warnings = [];
  const notes = [];
  if (!rtc.supported) {
    notes.push('RTCPeerConnection is unavailable; WebRTC leak test skipped.');
    return { warnings, notes };
  }
  if (rtc.error) notes.push(`WebRTC gathering ended with: ${rtc.error}`);
  const addresses = [...new Set(rtc.candidates.map((c) => c.address).filter(Boolean))];
  const plain = addresses.filter((a) => !a.endsWith('.local'));
  if (plain.length === 0) {
    notes.push('No plain IP ICE candidates observed (mDNS obfuscation or WebRTC blocked).');
    return { warnings, notes };
  }
  const echoIp = echo && echo.ip ? echo.ip : '';
  for (const address of plain) {
    if (isPrivateAddress(address)) {
      warnings.push(`WebRTC host candidate exposes a local network IP: ${address}`);
    } else if (echoIp && address !== echoIp) {
      if (isPrivateAddress(echoIp)) {
        warnings.push(
          `WebRTC exposed public IP ${address}; the echo endpoint saw ${echoIp} (private/loopback). ` +
          'Use an externally reachable echo URL to confirm whether that is your intended egress.'
        );
      } else {
        warnings.push(`WebRTC exposed public IP ${address}, which differs from the echo endpoint IP ${echoIp}`);
      }
    } else if (echoIp && address === echoIp) {
      notes.push(`WebRTC candidate ${address} matches the echo endpoint IP ${echoIp}.`);
    } else {
      warnings.push(`WebRTC exposed public IP ${address}; compare it with the expected proxy exit IP.`);
    }
  }
  return { warnings, notes };
}

function render(id, value) {
  $(id).textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

async function runCheck() {
  const echoUrl = $('echoUrl').value.trim();
  const stun = $('stunServer').value.trim();
  const button = $('run');
  button.disabled = true;
  $('status').textContent = 'Running check…';
  try {
    const snapshot = await collectEnvironment();
    let echo = null;
    let echoError = '';
    if (echoUrl) {
      try {
        const res = await fetch(echoUrl, { cache: 'no-store' });
        echo = await res.json();
      } catch (err) {
        echoError = String(err && err.message ? err.message : err);
      }
    }
    const rtc = await collectRtcCandidates(stun);
    const warnings = [];
    if (snapshot.webdriver) warnings.push('navigator.webdriver is true');
    if (!snapshot.hasChrome && !/Firefox\//.test(snapshot.ua)) warnings.push('window.chrome is missing');
    if (snapshot.visibility && snapshot.visibility !== 'visible') warnings.push(`page visibility is ${snapshot.visibility}`);
    if (snapshot.focused === false) warnings.push('document.hasFocus() is false');
    if (echoError) warnings.push(`Echo endpoint failed: ${echoError}`);
    warnings.push(...compareHeaders(snapshot, echo));
    const rtcResult = analyzeRtc(snapshot, echo, rtc);
    warnings.push(...rtcResult.warnings);

    render('warnings', warnings.length ? warnings.map((w) => `• ${w}`).join('\n') : 'No warnings.');
    render('notes', rtcResult.notes.join('\n') || '(none)');
    render('headers', echo ? echo : { error: echoError || 'Echo URL is empty' });
    render('fingerprint', snapshot);
    render('candidates', rtc);
    $('status').textContent = warnings.length ? `${warnings.length} warning(s)` : 'No warnings';
  } catch (err) {
    $('status').textContent = `Check failed: ${err && err.message ? err.message : err}`;
  } finally {
    button.disabled = false;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  $('run').addEventListener('click', runCheck);
});
