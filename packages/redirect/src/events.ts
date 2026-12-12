import { toDataPoint } from '@andrewconnell/slingshot-core';
import type { ClickEvent, ClickOutcome } from '@andrewconnell/slingshot-core';
import type { UaInfo } from './ua';

/** The referrer's lowercased hostname; `''` when absent or unparseable. */
export function referrerHost(referer: string | null): string {
  if (!referer) return '';
  try {
    return new URL(referer).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function clickEvent(input: {
  request: Request;
  hostname: string;
  path: string;
  linkId: string | null;
  outcome: ClickOutcome;
  ua: UaInfo;
}): ClickEvent {
  const { request, ua } = input;
  const cf = request.cf as IncomingRequestCfProperties | undefined;
  return {
    hostname: input.hostname,
    path: input.path,
    linkId: input.linkId,
    outcome: input.outcome,
    country: cf?.country ?? '',
    referrerHost: referrerHost(request.headers.get('referer')),
    browser: ua.browser,
    os: ua.os,
    device: ua.device,
    bot: ua.bot,
  };
}

/** Writes the event without blocking; a failure never fails the request. */
export function recordEvent(env: Env, event: ClickEvent): void {
  try {
    env.EVENTS.writeDataPoint(toDataPoint(event));
  } catch {
    // fixed message: no event detail
    console.error('slingshot: event write failed');
  }
}
