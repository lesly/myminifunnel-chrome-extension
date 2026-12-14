// The app moves from app.myminifunnel.com to app.kindknock.com. This version works with both, so it
// can be published before or after the switch.
export const OLD_APP = 'https://app.myminifunnel.com';
export const NEW_APP = 'https://app.kindknock.com';

// Until an account has connected on the new address. After the switch the old address forwards
// app pages to the new one, and keeps answering the API and funnel links.
export const DEFAULT_APP = OLD_APP;

/** The app address a page belongs to, or null when it is not one of ours. */
export function appOriginOf(url: string | undefined): string | null {
  try {
    const { origin } = new URL(url || '');
    return origin === OLD_APP || origin === NEW_APP ? origin : null;
  } catch {
    return null;
  }
}

/**
 * The app address a sign-in comes from, or null when it must not count. Funnel pages never count:
 * they open on both addresses for good, and the browser may hold an old sign-in on the one that is
 * not in use. The app's own pages open only on the address in use.
 */
export function signInOriginOf(url: string | undefined): string | null {
  const origin = appOriginOf(url);
  return origin && !/^\/(f(\/|$)|publicfunnel\/?$)/i.test(new URL(url!).pathname) ? origin : null;
}
