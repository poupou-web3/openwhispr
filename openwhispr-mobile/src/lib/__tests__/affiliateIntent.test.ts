import { redirectSystemPath } from '../../../app/+native-intent';
import { consumeAffiliateArrival } from '../affiliateLink';

describe('affiliate deep-link intent (offline fork)', () => {
  it('never captures creator-domain links as affiliate arrivals', () => {
    for (const path of [
      'https://try.openwhispr.com/creator',
      'https://try.openwhispr.com/creator/?via=x',
      'https://try.openwhispr.com/',
    ]) {
      expect(redirectSystemPath({ path, initial: true })).toBe(path);
      expect(consumeAffiliateArrival()).toBeNull();
    }
  });

  it('preserves non-affiliate app routes', () => {
    for (const path of [
      'openwhispr://keyboard?text=test',
      'openwhispr://oauth/callback',
      'https://elsewhere.test/creator',
    ]) {
      expect(redirectSystemPath({ path, initial: true })).toBe(path);
    }
  });
});
