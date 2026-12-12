import type { BotClass, DeviceClass } from '@andrewconnell/slingshot-core';

export interface UaInfo {
  browser: string;
  os: string;
  device: DeviceClass;
  bot: BotClass;
}

// Case-insensitive substrings, checked in this order: search, preview,
// other. A search crawler never gets OpenGraph passthrough.
export const SEARCH_CRAWLERS = [
  'googlebot',
  'bingbot',
  'applebot',
  'duckduckbot',
  'yandexbot',
  'baiduspider',
  'slurp',
] as const;

// iMessage sends a facebookexternalhit or Twitterbot UA, so it is covered.
export const PREVIEW_BOTS = [
  'slackbot',
  'slack-imgproxy',
  'discordbot',
  'twitterbot',
  'facebookexternalhit',
  'facebot',
  'linkedinbot',
  'skypeuripreview',
  'microsoftpreview',
  'telegrambot',
  'whatsapp',
  'mastodon',
  'cardyb',
  'redditbot',
  'embedly',
  'pinterestbot',
] as const;

export const OTHER_BOTS = [
  'bot',
  'crawl',
  'spider',
  'curl',
  'wget',
  'python-requests',
  'httpclient',
  'okhttp',
  'go-http-client',
  'headless',
] as const;

function hasAny(ua: string, tokens: readonly string[]): boolean {
  return tokens.some((token) => ua.includes(token));
}

function botClass(ua: string): BotClass {
  if (hasAny(ua, SEARCH_CRAWLERS)) return 'search';
  if (hasAny(ua, PREVIEW_BOTS)) return 'preview';
  if (hasAny(ua, OTHER_BOTS)) return 'other';
  return 'human';
}

function browserOf(ua: string): string {
  if (hasAny(ua, ['edg/', 'edgios/', 'edga/'])) return 'Edge';
  if (ua.includes('opr/')) return 'Opera';
  if (ua.includes('samsungbrowser')) return 'Samsung Internet';
  if (ua.includes('chrome/') || ua.includes('crios/')) return 'Chrome';
  if (ua.includes('firefox/') || ua.includes('fxios/')) return 'Firefox';
  if (ua.includes('safari/')) return 'Safari';
  return 'Other';
}

function osOf(ua: string): string {
  if (hasAny(ua, ['iphone', 'ipad', 'ipod'])) return 'iOS';
  if (ua.includes('android')) return 'Android';
  if (/\bcros\b/.test(ua)) return 'ChromeOS';
  if (ua.includes('windows')) return 'Windows';
  if (ua.includes('macintosh')) return 'macOS';
  if (ua.includes('linux')) return 'Linux';
  return 'Other';
}

function deviceOf(ua: string, os: string): DeviceClass {
  if (ua.includes('ipad')) return 'tablet';
  if (os === 'Android' && !ua.includes('mobile')) return 'tablet';
  if (ua.includes('mobi') || ua.includes('iphone')) return 'mobile';
  if (os === 'Windows' || os === 'macOS' || os === 'Linux') return 'desktop';
  if (os === 'ChromeOS') return 'desktop';
  return 'unknown';
}

/**
 * Reduces a user agent to coarse classes. The string itself is never
 * kept. A missing or empty UA is `other` with device `unknown`; every
 * other bot has device `bot`.
 */
export function classifyUserAgent(ua: string | null): UaInfo {
  if (!ua) {
    return { browser: 'Other', os: 'Other', device: 'unknown', bot: 'other' };
  }
  const lower = ua.toLowerCase();
  const bot = botClass(lower);
  if (bot !== 'human') {
    return { browser: 'Other', os: 'Other', device: 'bot', bot };
  }
  const os = osOf(lower);
  return {
    browser: browserOf(lower),
    os,
    device: deviceOf(lower, os),
    bot,
  };
}
