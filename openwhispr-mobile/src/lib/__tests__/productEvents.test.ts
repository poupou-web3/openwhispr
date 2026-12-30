import {
  PRODUCT_EVENT_CAPABILITIES,
  captureDictationContext,
  createProductEvents,
  initProductEvents,
  prepareProductEventsOptIn,
  recordDictationCompleted,
  recordOnboardingCompleted,
} from '../productEvents';

describe('offline product events stub', () => {
  it('exposes zero capabilities and keeps all event hooks inert', async () => {
    expect(PRODUCT_EVENT_CAPABILITIES).toEqual([]);
    expect(() => initProductEvents()).not.toThrow();
    expect(captureDictationContext({ userId: 'u1', isAnonymous: false })).toBeNull();
    expect(() =>
      recordDictationCompleted({ wordCount: 5, mode: 'private', source: 'keyboard' }),
    ).not.toThrow();
    await expect(prepareProductEventsOptIn()).resolves.toBeUndefined();
    expect(() => recordOnboardingCompleted({ setupMode: 'private' })).not.toThrow();

    const events = createProductEvents({});
    await expect(events.init()).resolves.toBeUndefined();
    await expect(events.flush()).resolves.toBeUndefined();
    await expect(events.reset()).resolves.toBeUndefined();
    await expect(events.recordAppSession()).resolves.toBeUndefined();
    await expect(events.recordOnboardingCompleted()).resolves.toBeUndefined();
    await expect(events.recordDictationCompleted()).resolves.toBeUndefined();
    expect(events.captureDictationContext()).toBeNull();
    await expect(events.prepareOptIn()).resolves.toBeUndefined();
    expect(() => events.dispose()).not.toThrow();
  });
});
