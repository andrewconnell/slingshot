import { describe, expect, it } from 'vitest';
import {
  classifyUserAgent,
  OTHER_BOTS,
  PREVIEW_BOTS,
  SEARCH_CRAWLERS,
} from '../src/ua';

const CHROME_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

describe('classifyUserAgent bots', () => {
  it.each([
    ['Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)', 'preview'],
    [
      'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
      'preview',
    ],
    [
      'Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5 skype-url-preview@microsoft.com',
      'preview',
    ],
    [
      'LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)',
      'preview',
    ],
    ['Twitterbot/1.0', 'preview'],
    [
      'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
      'preview',
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0',
      'preview',
    ],
    ['TelegramBot (like TwitterBot)', 'preview'],
    ['WhatsApp/2.23.20.0', 'preview'],
    [
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'search',
    ],
    [
      'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
      'search',
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.1.1 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)',
      'search',
    ],
    ['curl/8.4.0', 'other'],
  ])('%s is %s', (ua, bot) => {
    expect(classifyUserAgent(ua)).toEqual({
      browser: 'Other',
      os: 'Other',
      device: 'bot',
      bot,
    });
  });

  it.each([null, ''])('treats %j as other with an unknown device', (ua) => {
    expect(classifyUserAgent(ua)).toEqual({
      browser: 'Other',
      os: 'Other',
      device: 'unknown',
      bot: 'other',
    });
  });

  it('exposes the bot lists in lowercase', () => {
    for (const list of [SEARCH_CRAWLERS, PREVIEW_BOTS, OTHER_BOTS]) {
      for (const token of list) expect(token).toBe(token.toLowerCase());
    }
  });
});

describe('classifyUserAgent humans', () => {
  it.each([
    [CHROME_WIN, 'Chrome', 'Windows', 'desktop'],
    [CHROME_WIN + ' Edg/131.0.0.0', 'Edge', 'Windows', 'desktop'],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      'Safari',
      'iOS',
      'mobile',
    ],
    [
      'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      'Safari',
      'iOS',
      'tablet',
    ],
    [
      'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0',
      'Firefox',
      'Android',
      'mobile',
    ],
    [
      'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Chrome',
      'Android',
      'tablet',
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15',
      'Safari',
      'macOS',
      'desktop',
    ],
    [
      'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
      'Firefox',
      'Linux',
      'desktop',
    ],
    [
      'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Chrome',
      'ChromeOS',
      'desktop',
    ],
    [CHROME_WIN + ' OPR/115.0.0.0', 'Opera', 'Windows', 'desktop'],
    [
      'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
      'Samsung Internet',
      'Android',
      'mobile',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1',
      'Chrome',
      'iOS',
      'mobile',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15',
      'Firefox',
      'iOS',
      'mobile',
    ],
    [
      'Mozilla/4.0 (compatible; ms-office; MSOffice 16) Microsoft Office Word 2016 (Windows NT 10.0)',
      'Other',
      'Windows',
      'desktop',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 EdgiOS/131.0.0.0 Mobile/15E148 Safari/605.1.15',
      'Edge',
      'iOS',
      'mobile',
    ],
    [
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 EdgA/131.0.0.0',
      'Edge',
      'Android',
      'mobile',
    ],
    ['SomethingUnknown/1.0', 'Other', 'Other', 'unknown'],
  ])('%s', (ua, browser, os, device) => {
    expect(classifyUserAgent(ua)).toEqual({
      browser,
      os,
      device,
      bot: 'human',
    });
  });
});
