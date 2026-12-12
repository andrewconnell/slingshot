import { isIsoDateTime } from '@andrewconnell/slingshot-core';
import { ApiFailure } from './errors';

type ConstraintKind = 'UNIQUE' | 'FOREIGN KEY';

// True for a D1 error about a failed constraint of this kind, and,
// when given, on this target (for example `link.shortio_id`).
export function isConstraintError(err: unknown, kind: ConstraintKind, target?: string): boolean {
  return (
    err instanceof Error &&
    err.message.includes(`${kind} constraint failed`) &&
    (target === undefined || err.message.includes(target))
  );
}

// Every service catch around a D1 write is exactly
// `catch (err) { rethrowAs(err, [...]) }`: the first matching rule's
// failure is thrown, anything else is rethrown unchanged.
export function rethrowAs(
  err: unknown,
  rules: ReadonlyArray<{ kind: ConstraintKind; target?: string; failure: () => ApiFailure }>,
): never {
  for (const rule of rules) {
    if (isConstraintError(err, rule.kind, rule.target)) {
      throw rule.failure();
    }
  }
  throw err;
}

// Every computed date a service writes to D1: UTC with milliseconds,
// within the years 0000-9999 that core's isIsoDateTime accepts, so SQL
// string order is time order and the row stays servable.
export function toD1Time(d: Date): string {
  const text = Number.isNaN(d.getTime()) ? '' : d.toISOString();
  if (!isIsoDateTime(text)) {
    throw new ApiFailure(400, 'invalid_schedule', 'Dates must fall between the years 0000 and 9999.');
  }
  return text;
}
