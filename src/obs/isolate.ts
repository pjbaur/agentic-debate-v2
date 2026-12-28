/**
 * The obs trace and the live feed are side channels: a sink that throws must not
 * change what happens to the debate. The engine wraps both sinks once per run;
 * each warns on its first failure and stays quiet after that.
 */
import type { FeedPort } from './feed.js';
import type { ObsPort } from './port.js';

function guard<E>(name: string, emit: (event: E) => void): (event: E) => void {
  let warned = false;
  return (event) => {
    try {
      emit(event);
    } catch (error) {
      if (warned) return;
      warned = true;
      const message = error instanceof Error ? error.message : String(error);
      console.error(`warning: ${name} sink threw; the debate continues (${message})`);
    }
  };
}

export function isolateObs(obs: ObsPort): ObsPort {
  return { enabled: obs.enabled, trace: guard('obs', (event) => obs.trace(event)) };
}

export function isolateFeed(feed: FeedPort): FeedPort {
  return { enabled: feed.enabled, emit: guard('feed', (event) => feed.emit(event)) };
}
