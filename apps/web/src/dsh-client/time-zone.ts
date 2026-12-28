// The DSH prompt and schedule APIs accept UTC or an IANA Area/Location identifier.
const areaLocation = /^[A-Za-z][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_+.-]+)+$/;

export function browserTimeZone(): string | undefined {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (zone === '+00:00' || zone === '-00:00' || zone === 'GMT') return 'UTC';
  return zone === 'UTC' || areaLocation.test(zone) ? zone : undefined;
}
