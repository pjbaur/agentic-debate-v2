/**
 * The obs trace and the live feed are side channels: a sink that throws, at once or
 * by a promise it returns, must not change what happens to the debate. The engine wraps both sinks once per run;
 * each warns on its first failure and stays quiet after that.
 */
import type { FeedPort } from './feed.js';
import type { ObsPort } from './port.js';

function guard<E>(name: string, emit: (event: E) => void): (event: E) => void {
  let warned = false;
  const fail = (error: unknown): void => {
    if (warned) return;
    warned = true;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`warning: ${name} sink threw; the debate continues (${message})`);
  };
  return (event) => {
    try {
      // `void` in the port's type does not keep a sink from being async.
      Promise.resolve(emit(event)).catch(fail);
    } catch (error) {
      fail(error);
    }
  };
}

export function isolateObs(obs: ObsPort): ObsPort {
  return { enabled: obs.enabled, trace: guard('obs', (event) => obs.trace(event)) };
}

export function isolateFeed(feed: FeedPort): FeedPort {
  return { enabled: feed.enabled, emit: guard('feed', (event) => feed.emit(event)) };
}
