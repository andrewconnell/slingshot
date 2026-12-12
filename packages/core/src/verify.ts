/**
 * The request header the CLI's cutover check sets so the redirect
 * Worker answers for a given hostname before DNS points at it.
 */
export const VERIFY_HOST_HEADER = 'x-slingshot-host';
