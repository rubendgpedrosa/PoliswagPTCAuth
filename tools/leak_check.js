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
  let locale = '';
  try {
    const intl = Intl.DateTimeFormat().resolvedOptions();
    timezone = intl.timeZone || '';
    locale = intl.locale || '';
  } catch {}
  const worker = await collectWorkerEnvironment();
  const audio = await collectAudioFingerprint();
  const mediaDevices = await collectMediaDevices();
  const permissions = await collectPermissions();
  const storageEstimate = await collectStorageEstimate();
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
    locale,
    screen: {
      width: screen.width,
      height: screen.height,
      availWidth: screen.availWidth,
      availHeight: screen.availHeight,
      colorDepth: screen.colorDepth,
      dpr: window.devicePixelRatio || 1,
    },
    inner: { width: window.innerWidth, height: window.innerHeight },
    outer: { width: window.outerWidth, height: window.outerHeight },
    maxTouchPoints: typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0,
    hardwareConcurrency: typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 0,
    deviceMemory: typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory : null,
    plugins: navigator.plugins ? navigator.plugins.length : 0,
    webgl,
    webgl2: collectWebgl2(),
    fonts: detectFonts(),
    audio,
    mediaDevices,
    permissions,
    storageEstimate,
    extensionSurface: collectExtensionSurface(),
    visibility: document.visibilityState || '',
    focused: typeof document.hasFocus === 'function' ? document.hasFocus() : null,
    worker,
  };
}

// Reads navigator/Intl inside a Blob worker to catch values that were spoofed per
// page or injected through CDP overrides that do not reach workers.
function collectWorkerEnvironment() {
  return new Promise((resolve) => {
    if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL === 'undefined') {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    try {
      const source = `self.onmessage = function () {
        try {
          var tz = '', loc = '';
          try { var r = Intl.DateTimeFormat().resolvedOptions(); tz = r.timeZone || ''; loc = r.locale || ''; } catch (e) {}
          self.postMessage({
            ua: navigator.userAgent || '',
            platform: navigator.platform || '',
            language: navigator.language || '',
            languages: Array.isArray(navigator.languages) ? Array.from(navigator.languages) : [],
            hardwareConcurrency: typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 0,
            timezone: tz,
            locale: loc
          });
        } catch (e) { self.postMessage(null); }
      };`;
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      const worker = new Worker(url);
      const cleanup = () => {
        try { worker.terminate(); } catch {}
        try { URL.revokeObjectURL(url); } catch {}
      };
      const timer = setTimeout(() => { cleanup(); finish(null); }, 800);
      worker.onmessage = (ev) => {
        clearTimeout(timer);
        cleanup();
        finish(ev && ev.data ? ev.data : null);
      };
      worker.onerror = () => {
        clearTimeout(timer);
        cleanup();
        finish(null);
      };
      worker.postMessage('probe');
    } catch {
      finish(null);
    }
  });
}

function collectWebgl2() {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    };
  } catch {
    return null;
  }
}

function detectFonts() {
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return [];
    const probe = 'mmmmmmmmmmlli';
    const fallback = 'monospace';
    ctx.font = `72px ${fallback}`;
    const base = ctx.measureText(probe).width;
    const candidates = [
      'Arial', 'Arial Black', 'Calibri', 'Cambria', 'Comic Sans MS', 'Courier New', 'DejaVu Sans',
      'Georgia', 'Helvetica', 'Impact', 'Liberation Sans', 'Noto Sans', 'Roboto', 'Segoe UI',
      'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Ubuntu', 'Verdana',
    ];
    const found = [];
    for (const name of candidates) {
      ctx.font = `72px "${name}", ${fallback}`;
      if (Math.abs(ctx.measureText(probe).width - base) > 0.5) found.push(name);
    }
    return found;
  } catch {
    return [];
  }
}

function collectAudioFingerprint() {
  return new Promise((resolve) => {
    try {
      const OAC = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
      if (!OAC) {
        resolve(null);
        return;
      }
      const ctx = new OAC(1, 44100, 44100);
      const osc = ctx.createOscillator();
      const comp = ctx.createDynamicsCompressor();
      osc.type = 'triangle';
      osc.frequency.value = 10000;
      comp.threshold.value = -50;
      comp.knee.value = 40;
      comp.ratio.value = 12;
      comp.attack.value = 0;
      comp.release.value = 0.25;
      osc.connect(comp);
      comp.connect(ctx.destination);
      osc.start(0);
      ctx.oncomplete = (ev) => {
        try {
          const data = ev.renderedBuffer.getChannelData(0);
          let sum = 0;
          for (let i = 0; i < data.length; i += 100) sum += Math.abs(data[i]);
          resolve(Number(sum.toFixed(4)));
        } catch {
          resolve(null);
        }
      };
      ctx.startRendering();
    } catch {
      resolve(null);
    }
  });
}

async function collectMediaDevices() {
  try {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') return null;
    const devices = await navigator.mediaDevices.enumerateDevices();
    const counts = { audioinput: 0, audiooutput: 0, videoinput: 0 };
    let labelled = 0;
    for (const d of devices) {
      if (Object.prototype.hasOwnProperty.call(counts, d.kind)) counts[d.kind] += 1;
      if (d.label) labelled += 1;
    }
    return { total: devices.length, labelled, ...counts };
  } catch (err) {
    return { error: String(err && err.message ? err.message : err) };
  }
}

async function collectPermissions() {
  try {
    if (!navigator.permissions || typeof navigator.permissions.query !== 'function') return null;
    const out = {};
    for (const name of ['notifications', 'geolocation', 'camera', 'microphone']) {
      try {
        out[name] = (await navigator.permissions.query({ name })).state;
      } catch {
        out[name] = 'unknown';
      }
    }
    return out;
  } catch {
    return null;
  }
}

async function collectStorageEstimate() {
  try {
    if (!navigator.storage || typeof navigator.storage.estimate !== 'function') return null;
    const est = await navigator.storage.estimate();
    return { usage: est.usage || 0, quota: est.quota || 0 };
  } catch {
    return null;
  }
}

function collectExtensionSurface() {
  try {
    const html = document.documentElement ? document.documentElement.outerHTML : '';
    return { domRefs: /(?:chrome|moz)-extension:\/\//i.test(html) };
  } catch {
    return { domRefs: false };
  }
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
    const headerFirst = String(h['accept-language']).split(',')[0].trim().split(';')[0].trim().toLowerCase();
    const jsLanguage = String(snapshot.language || '').trim().toLowerCase();
    if (headerFirst && jsLanguage && headerFirst !== jsLanguage) {
      warnings.push('Accept-Language header differs from navigator.language');
    }
  }
  return warnings;
}

function compareEnvironment(snapshot) {
  const warnings = [];
  const w = snapshot.worker;
  if (w) {
    if (w.ua && w.ua !== snapshot.ua) warnings.push('Web Worker userAgent differs from the page');
    if (w.platform && w.platform !== snapshot.platform) warnings.push('Web Worker platform differs from the page');
    if (typeof w.hardwareConcurrency === 'number' && w.hardwareConcurrency !== snapshot.hardwareConcurrency) {
      warnings.push('Web Worker hardwareConcurrency differs from the page');
    }
    if (w.language && w.language.toLowerCase() !== String(snapshot.language || '').toLowerCase()) {
      warnings.push('Web Worker language differs from the page');
    }
    if (Array.isArray(w.languages) && Array.isArray(snapshot.languages)
        && w.languages.join(',') !== snapshot.languages.join(',')) {
      warnings.push('Web Worker languages differ from the page');
    }
    if (w.timezone && w.timezone !== snapshot.timezone) warnings.push('Web Worker timezone differs from the page');
    if (w.locale && w.locale !== snapshot.locale) warnings.push('Web Worker Intl locale differs from the page');
  }
  if (snapshot.outer && (snapshot.outer.width === 0 || snapshot.outer.height === 0)) {
    warnings.push('window.outerWidth or outerHeight is 0');
  }
  if (snapshot.inner && snapshot.outer) {
    if (snapshot.outer.width && snapshot.inner.width > snapshot.outer.width) {
      warnings.push('window.innerWidth is larger than outerWidth');
    }
    if (snapshot.outer.height && snapshot.inner.height > snapshot.outer.height) {
      warnings.push('window.innerHeight is larger than outerHeight');
    }
  }
  if (snapshot.inner && snapshot.screen) {
    if (snapshot.screen.width && snapshot.inner.width > snapshot.screen.width + 1) {
      warnings.push('window.innerWidth is larger than the screen width');
    }
    if (snapshot.screen.height && snapshot.inner.height > snapshot.screen.height + 1) {
      warnings.push('window.innerHeight is larger than the screen height');
    }
    if (typeof snapshot.screen.dpr === 'number' && snapshot.screen.dpr <= 0) {
      warnings.push('devicePixelRatio is not positive');
    }
  }
  if (snapshot.extensionSurface && snapshot.extensionSurface.domRefs) {
    warnings.push('DOM references a browser-extension URL');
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
    warnings.push(...compareEnvironment(snapshot));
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
