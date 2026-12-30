import {
  getAppsFlyerAttributionConsent,
  getAppsFlyerRevenueId,
  initAppsFlyer,
  logAppsFlyerEvent,
  logPaywallViewed,
  logSubscription,
  logTranscriptionCompleted,
  logTutorialCompletion,
  recheckAppsFlyerTrackingAuthorization,
  refreshAppsFlyerTrackingAuthorization,
  setAppsFlyerTrackingAuthorizationStatus,
  subscribeAppsFlyerAttribution,
} from '../appsflyer';

describe('offline AppsFlyer stub', () => {
  it('always reports attribution consent revoked and no attribution ID', async () => {
    expect(getAppsFlyerAttributionConsent()).toBe('revoked');
    await expect(getAppsFlyerRevenueId()).resolves.toBeNull();
    const unsubscribe = subscribeAppsFlyerAttribution(jest.fn());
    expect(() => unsubscribe()).not.toThrow();
  });

  it('treats initialization, ATT sync, and all event logging as no-ops', async () => {
    expect(() => initAppsFlyer()).not.toThrow();
    expect(() => setAppsFlyerTrackingAuthorizationStatus('authorized')).not.toThrow();
    await expect(refreshAppsFlyerTrackingAuthorization()).resolves.toBeUndefined();
    await expect(recheckAppsFlyerTrackingAuthorization()).resolves.toBeUndefined();
    expect(() => logAppsFlyerEvent('any_event', { ok: true })).not.toThrow();
    expect(() => logTutorialCompletion({ selectedMode: 'private' })).not.toThrow();
    expect(() => logTranscriptionCompleted({ provider: 'tinyasr', source: 'keyboard' })).not.toThrow();
    expect(() => logPaywallViewed('account_billing_open')).not.toThrow();
    expect(() => logSubscription('pro.monthly', 'account_billing_open')).not.toThrow();
  });
});
