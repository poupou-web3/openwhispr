import type { ComponentType } from 'react';

// Crash reporting and session replays are completely removed in this offline fork.
const noop = (..._args: unknown[]): void => {};
const noopAsync = async (..._args: unknown[]): Promise<boolean> => true;

export const Sentry = {
  init: noop,
  close: noopAsync,
  wrap: <T extends ComponentType<any>>(component: T): T => component,
  captureException: noop,
  captureMessage: noop,
  captureEvent: noop,
  addBreadcrumb: noop,
  withScope: (callback: (scope: {
    setTag: typeof noop;
    setExtra: typeof noop;
    setContext: typeof noop;
    setLevel: typeof noop;
    setFingerprint: typeof noop;
  }) => void): void => {
    callback({
      setTag: noop,
      setExtra: noop,
      setContext: noop,
      setLevel: noop,
      setFingerprint: noop,
    });
  },
  setTag: noop,
  setContext: noop,
  setExtra: noop,
  setUser: noop,
  startSpan: <T>(_context: unknown, callback: () => T): T => callback(),
  mobileReplayIntegration: (): null => null,
};

export function initSentry(): void {}
