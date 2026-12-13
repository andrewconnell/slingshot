import { describe, expect, it } from 'vitest';
import { VERIFY_HOST_HEADER } from '../src/verify';

describe('VERIFY_HOST_HEADER', () => {
  it('is the lowercase x-slingshot-host header name', () => {
    expect(VERIFY_HOST_HEADER).toBe('x-slingshot-host');
  });
});
