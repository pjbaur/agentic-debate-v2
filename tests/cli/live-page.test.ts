import { describe, it, expect } from 'vitest';
import { loadFeedPage } from '@/cli.js';

describe('debate live page', () => {
  it('the page file the live command reads exists and is the feed client', () => {
    expect(loadFeedPage()).toContain("new EventSource('/feed')");
  });
});
