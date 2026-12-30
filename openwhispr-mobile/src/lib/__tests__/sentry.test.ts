import React from 'react';
import { initSentry, Sentry } from '../sentry';

describe('offline Sentry stub', () => {
  it('initializes as a no-op and keeps all reporting methods inert', async () => {
    expect(() => initSentry()).not.toThrow();
    expect(() => Sentry.init()).not.toThrow();
    await expect(Sentry.close()).resolves.toBe(true);
    expect(() => Sentry.captureException(new Error('boom'))).not.toThrow();
    expect(() => Sentry.captureMessage('msg')).not.toThrow();
    expect(() => Sentry.captureEvent()).not.toThrow();
    expect(() => Sentry.addBreadcrumb()).not.toThrow();
    expect(() => Sentry.setTag()).not.toThrow();
    expect(() => Sentry.setContext()).not.toThrow();
    expect(() => Sentry.setExtra()).not.toThrow();
    expect(() => Sentry.setUser()).not.toThrow();
    expect(Sentry.mobileReplayIntegration()).toBeNull();
  });

  it('passes components, scopes, and spans through locally', () => {
    const Dummy = (): React.ReactElement | null => null;
    expect(Sentry.wrap(Dummy)).toBe(Dummy);

    const called = jest.fn();
    Sentry.withScope((scope) => {
      scope.setTag();
      scope.setExtra();
      scope.setContext();
      scope.setLevel();
      scope.setFingerprint();
      called();
    });
    expect(called).toHaveBeenCalledTimes(1);

    expect(Sentry.startSpan({ name: 'local' }, () => 42)).toBe(42);
  });
});
