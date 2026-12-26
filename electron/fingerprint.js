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
  'America/Los_Angeles': { timezone: 'America/Los_Angeles', tzOffset: 480, languages: ['en-US', 'en'], acceptLanguage: 'en-US,en;q=0.9' },
  'America/New_York': { timezone: 'America/New_York', tzOffset: 300, languages: ['en-US', 'en'], acceptLanguage: 'en-US,en;q=0.9' },
  'Asia/Tokyo': { timezone: 'Asia/Tokyo', tzOffset: -540, languages: ['ja-JP', 'ja', 'en'], acceptLanguage: 'ja-JP,ja;q=0.9,en;q=0.8' },
  'Europe/London': { timezone: 'Europe/London', tzOffset: 0, languages: ['en-GB', 'en'], acceptLanguage: 'en-GB,en;q=0.9' },
  'Asia/Singapore': { timezone: 'Asia/Singapore', tzOffset: -480, languages: ['en-SG', 'en', 'zh-CN'], acceptLanguage: 'en-SG,en;q=0.9,zh-CN;q=0.8' },
};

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
  const tzKey = overrides.timezone && LOCALE_PRESETS[overrides.timezone] ? overrides.timezone : 'Asia/Shanghai';
  const loc = LOCALE_PRESETS[tzKey];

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
    languages: overrides.languages || loc.languages,
    acceptLanguage: overrides.acceptLanguage || loc.acceptLanguage,
  };
}

function ensureFingerprint(acct) {
  if (!acct) return null;
  if (acct.fingerprint && typeof acct.fingerprint.seed === 'number' && acct.fingerprint.userAgent) {
    const tzKey = acct.fingerprint.timezone && LOCALE_PRESETS[acct.fingerprint.timezone] ? acct.fingerprint.timezone : 'Asia/Shanghai';
    const loc = LOCALE_PRESETS[tzKey];
    acct.fingerprint = {
      ...generateFingerprint(acct.id, { seed: acct.fingerprint.seed, timezone: tzKey }),
      ...acct.fingerprint,
      timezone: loc.timezone,
      tzOffset: loc.tzOffset,
      languages: Array.isArray(acct.fingerprint.languages) && acct.fingerprint.languages.length ? acct.fingerprint.languages : loc.languages,
      acceptLanguage: acct.fingerprint.acceptLanguage || loc.acceptLanguage,
    };
    return acct.fingerprint;
  }
  acct.fingerprint = generateFingerprint(acct.id);
  return acct.fingerprint;
}

module.exports = {
  LOCALE_PRESETS,
  generateFingerprint,
  ensureFingerprint,
};
