import {
  checkAndClaimAffiliate,
  requestTrackingForCreatorCode,
} from '../affiliateAttribution';

describe('offline affiliate attribution stub', () => {
  it('performs no tracking request or affiliate claim', async () => {
    await expect(requestTrackingForCreatorCode()).resolves.toBeUndefined();
    await expect(checkAndClaimAffiliate('creator-code')).resolves.toBeNull();
  });
});
