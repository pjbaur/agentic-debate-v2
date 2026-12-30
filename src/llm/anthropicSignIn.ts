import { TokenCache } from '@anthropic-ai/sdk/lib/credentials/token-cache';
import { defaultCredentials } from '@anthropic-ai/sdk/lib/credentials/credential-chain';

/** What a call needs to run as the person signed in with Anthropic's `ant auth login`. */
export interface SignIn {
  /** pi-ai reads the token from here and sends it as a bearer token. */
  env: { ANTHROPIC_AUTH_TOKEN: string };
  headers: Record<string, string>;
}

const BASE_URL = 'https://api.anthropic.com';

/** The profile found last. It keeps the token until it runs out, and lets two calls share one refresh. */
let profile: { tokens: TokenCache; headers: Record<string, string> } | null = null;

/**
 * The sign-in of `ant auth login`, refreshed when it has run out, or null when there
 * is none. pi-ai leaves this profile alone on purpose, so whoever wants it asks here.
 * The token goes into the one call and nowhere else; an error never quotes it.
 */
export async function anthropicSignIn(): Promise<SignIn | null> {
  try {
    if (!profile) {
      const found = await defaultCredentials({ baseURL: BASE_URL, fetch });
      if (!found) return null;
      profile = { tokens: new TokenCache(found.provider), headers: found.extraHeaders };
    }
    return { env: { ANTHROPIC_AUTH_TOKEN: await profile.tokens.getToken() }, headers: profile.headers };
  } catch {
    // Whoever signs in again while this runs is to be found at the next call.
    profile = null;
    throw new Error('The Anthropic sign-in could not be used. Sign in again with `ant auth login`.');
  }
}
