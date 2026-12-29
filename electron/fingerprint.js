const crypto = require('crypto');

const CHROME_BUILDS = [
  ['131', '6778'],
  ['132', '6834'],
  ['133', '6943'],
  ['134', '6998'],
  ['135', '7049'],
  ['136', '7103'],
  ['137', '7151'],
];

function buildRealisticUa(rng) {
  const [major, build] = pick(rng, CHROME_BUILDS);
  const patch = 40 + (Math.floor(rng() * 140) % 140);
  const isMac = rng() < 0.25;
  if (isMac) {
    const macVer = pick(rng, ['10_15_7', '13_6_9', '14_5_0', '14_6_1', '15_1_0']);
    return {
      ua: `Mozilla/5.0 (Macintosh; Intel Mac OS X ${macVer}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.${build}.${patch} Safari/537.36`,
      platform: 'MacIntel',
    };
  }
  return {
    ua: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.${build}.${patch} Safari/537.36`,
    platform: 'Win32',
  };
}

const GPU_POOL = [
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 SUPER Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 770 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 6600 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)' },
];

const SCREEN_POOL = [
  { width: 1920, height: 1080 },
  { width: 2560, height: 1440 },
  { width: 1680, height: 1050 },
  { width: 1600, height: 900 },
  { width: 1440, height: 900 },
];

const CPU_POOL = [4, 6, 8, 12, 16];
const MEM_POOL = [4, 8, 16];

const LOCALE_PRESETS = {
  'Asia/Shanghai': { timezone: 'Asia/Shanghai', tzOffset: -480, languages: ['zh-CN', 'zh', 'en'], acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.8' },
  'Asia/Hong_Kong': { timezone: 'Asia/Hong_Kong', tzOffset: -480, languages: ['zh-HK', 'zh-TW', 'en'], acceptLanguage: 'zh-HK,zh-TW;q=0.9,en;q=0.8' },
  'Asia/Taipei': { timezone: 'Asia/Taipei', tzOffset: -480, languages: ['zh-TW', 'zh', 'en'], acceptLanguage: 'zh-TW,zh;q=0.9,en;q=0.8' },
  'America/Los_Angeles': { timezone: 'America/Los_Angeles', tzOffset: 480, languages: ['en-US', 'en'], acceptLanguage: 'en-US,en;q=0.9' },
  'America/New_York': { timezone: 'America/New_York', tzOffset: 300, languages: ['en-US', 'en'], acceptLanguage: 'en-US,en;q=0.9' },
  'America/Chicago': { timezone: 'America/Chicago', tzOffset: 360, languages: ['en-US', 'en'], acceptLanguage: 'en-US,en;q=0.9' },
  'Asia/Tokyo': { timezone: 'Asia/Tokyo', tzOffset: -540, languages: ['ja-JP', 'ja', 'en'], acceptLanguage: 'ja-JP,ja;q=0.9,en;q=0.8' },
  'Asia/Seoul': { timezone: 'Asia/Seoul', tzOffset: -540, languages: ['ko-KR', 'ko', 'en'], acceptLanguage: 'ko-KR,ko;q=0.9,en;q=0.8' },
  'Europe/London': { timezone: 'Europe/London', tzOffset: 0, languages: ['en-GB', 'en'], acceptLanguage: 'en-GB,en;q=0.9' },
  'Europe/Berlin': { timezone: 'Europe/Berlin', tzOffset: -60, languages: ['de-DE', 'de', 'en'], acceptLanguage: 'de-DE,de;q=0.9,en;q=0.8' },
  'Europe/Paris': { timezone: 'Europe/Paris', tzOffset: -60, languages: ['fr-FR', 'fr', 'en'], acceptLanguage: 'fr-FR,fr;q=0.9,en;q=0.8' },
  'Asia/Singapore': { timezone: 'Asia/Singapore', tzOffset: -480, languages: ['en-SG', 'en', 'zh-CN'], acceptLanguage: 'en-SG,en;q=0.9,zh-CN;q=0.8' },
  'Asia/Bangkok': { timezone: 'Asia/Bangkok', tzOffset: -420, languages: ['th-TH', 'th', 'en'], acceptLanguage: 'th-TH,th;q=0.9,en;q=0.8' },
  'Asia/Ho_Chi_Minh': { timezone: 'Asia/Ho_Chi_Minh', tzOffset: -420, languages: ['vi-VN', 'vi', 'en'], acceptLanguage: 'vi-VN,vi;q=0.9,en;q=0.8' },
  'Asia/Kuala_Lumpur': { timezone: 'Asia/Kuala_Lumpur', tzOffset: -480, languages: ['ms-MY', 'en'], acceptLanguage: 'ms-MY,en;q=0.9' },
  'Australia/Sydney': { timezone: 'Australia/Sydney', tzOffset: -600, languages: ['en-AU', 'en'], acceptLanguage: 'en-AU,en;q=0.9' },
  UTC: { timezone: 'UTC', tzOffset: 0, languages: ['en-US', 'en'], acceptLanguage: 'en-US,en;q=0.9' },
};

function computeDynamicTzOffset(tzName) {
  try {
    const now = new Date();
    const utcDate = new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }));
    const tzDate = new Date(now.toLocaleString('en-US', { timeZone: tzName }));
    return Math.round((utcDate.getTime() - tzDate.getTime()) / 60000);
  } catch {
    return null;
  }
}

function resolveLocaleSpec(tzInput, curOffset) {
  const tz = String(tzInput || '').trim();
  if (tz && LOCALE_PRESETS[tz]) return LOCALE_PRESETS[tz];
  if (tz) {
    const dynOffset = computeDynamicTzOffset(tz);
    if (dynOffset !== null) {
      return {
        timezone: tz,
        tzOffset: typeof curOffset === 'number' ? curOffset : dynOffset,
        languages: ['en-US', 'en'],
        acceptLanguage: 'en-US,en;q=0.9',
      };
    }
  }
  return LOCALE_PRESETS['Asia/Shanghai'];
}

function hashSeed(str) {
  const h = crypto.createHash('sha256').update(String(str || 'default')).digest();
  return h.readUInt32LE(0) || 1337;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length) % arr.length];
}

function generateFingerprint(seedKey, overrides = {}) {
  const seed = typeof overrides.seed === 'number' ? overrides.seed : hashSeed(seedKey);
  const rng = mulberry32(seed);
  const uaObj = buildRealisticUa(rng);
  const gpuObj = uaObj.platform === 'MacIntel' ? GPU_POOL[GPU_POOL.length - 1] : pick(rng, GPU_POOL.slice(0, -1));
  const scr = pick(rng, SCREEN_POOL);
  const loc = resolveLocaleSpec(overrides.timezone, overrides.tzOffset);

  return {
    enabled: overrides.enabled !== false,
    webrtcBlock: overrides.webrtcBlock !== false,
    seed,
    userAgent: overrides.userAgent || uaObj.ua,
    platform: overrides.platform || uaObj.platform,
    hardwareConcurrency: overrides.hardwareConcurrency || pick(rng, CPU_POOL),
    deviceMemory: overrides.deviceMemory || pick(rng, MEM_POOL),
    screenWidth: overrides.screenWidth || scr.width,
    screenHeight: overrides.screenHeight || scr.height,
    webglVendor: overrides.webglVendor || gpuObj.vendor,
    webglRenderer: overrides.webglRenderer || gpuObj.renderer,
    timezone: loc.timezone,
    tzOffset: loc.tzOffset,
    languages: Array.isArray(overrides.languages) && overrides.languages.length ? overrides.languages : loc.languages,
    acceptLanguage: overrides.acceptLanguage || loc.acceptLanguage,
  };
}

function ensureFingerprint(acct) {
  if (!acct) return null;
  const cur = acct.fingerprint && typeof acct.fingerprint === 'object' ? acct.fingerprint : {};
  if (typeof cur.seed === 'number' && cur.userAgent) {
    const loc = resolveLocaleSpec(cur.timezone, cur.tzOffset);
    acct.fingerprint = {
      ...generateFingerprint(acct.id, { seed: cur.seed, timezone: loc.timezone }),
      ...cur,
      timezone: loc.timezone,
      tzOffset: loc.tzOffset,
      languages: Array.isArray(cur.languages) && cur.languages.length ? cur.languages : loc.languages,
      acceptLanguage: cur.acceptLanguage || loc.acceptLanguage,
    };
    return acct.fingerprint;
  }
  // Preserve any partial fingerprint fields (especially timezone / enabled / webrtcBlock) when generating seed!
  acct.fingerprint = generateFingerprint(acct.id, cur);
  return acct.fingerprint;
}

module.exports = {
  LOCALE_PRESETS,
  generateFingerprint,
  ensureFingerprint,
};
