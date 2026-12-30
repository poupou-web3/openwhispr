import {
  getTrackingAuthorizationStatus,
  requestTrackingAuthorization,
} from '@/lib/trackingTransparency';

describe('offline tracking transparency stub', () => {
  it('always reports tracking denied without prompting or calling a native SDK', async () => {
    await expect(getTrackingAuthorizationStatus()).resolves.toBe('denied');
    await expect(requestTrackingAuthorization()).resolves.toBe('denied');
  });
});
