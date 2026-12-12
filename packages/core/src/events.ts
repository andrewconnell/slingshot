export type ClickOutcome = 'redirect' | 'expired' | 'passthrough' | 'not-found';
export type BotClass = 'human' | 'preview' | 'search' | 'other';
export type DeviceClass = 'desktop' | 'mobile' | 'tablet' | 'bot' | 'unknown';

/**
 * One click or not-found request. It carries no IP address, full user
 * agent, full referrer URL or query string, by design.
 */
export interface ClickEvent {
  hostname: string;
  path: string;
  /** The matched link, `null` when no link matched. */
  linkId: string | null;
  outcome: ClickOutcome;
  /** Two-letter country from Cloudflare, `''` when unknown. */
  country: string;
  /** Hostname of the referrer, `''` when absent. */
  referrerHost: string;
  browser: string;
  os: string;
  device: DeviceClass;
  bot: BotClass;
}

/** The order of an event's fields in an Analytics Engine data point. */
export const EVENT_BLOBS = [
  'hostname',
  'path',
  'linkId',
  'outcome',
  'country',
  'referrerHost',
  'browser',
  'os',
  'device',
  'bot',
] as const;

const MAX_PATH = 256;
const MAX_INDEX = 96;

/** Maps an event to its Analytics Engine data point. */
export function toDataPoint(event: ClickEvent): AnalyticsEngineDataPoint {
  const blobs = EVENT_BLOBS.map((key) => {
    const value = event[key] ?? '';
    return key === 'path' ? value.slice(0, MAX_PATH) : value;
  });
  return {
    blobs,
    doubles: [1],
    indexes: [event.hostname.slice(0, MAX_INDEX)],
  };
}
