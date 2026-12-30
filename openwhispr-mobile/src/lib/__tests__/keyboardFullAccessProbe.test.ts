import {
  dismissFullAccessBanner,
  evaluate,
  reportIfDue,
  shouldShowFullAccessBanner,
  startKeyboardFullAccessProbe,
} from '../keyboardFullAccessProbe';

describe('offline keyboard full access probe stub', () => {
  it('never banners or sends telemetry reports', () => {
    const reading = evaluate(Date.now());
    expect(reading).toEqual({ hasFullAccess: true, shouldBanner: false });
    expect(shouldShowFullAccessBanner(reading)).toBe(false);
    expect(() => dismissFullAccessBanner(Date.now())).not.toThrow();
    expect(reportIfDue(Date.now())).toBeNull();
    const stop = startKeyboardFullAccessProbe();
    expect(() => stop()).not.toThrow();
  });
});
