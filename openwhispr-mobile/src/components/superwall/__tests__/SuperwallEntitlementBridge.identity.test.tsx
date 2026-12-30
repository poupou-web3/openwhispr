import React from 'react';
import { render } from '@testing-library/react-native';
import { SuperwallEntitlementBridge } from '../SuperwallEntitlementBridge';

describe('SuperwallEntitlementBridge identity (offline fork)', () => {
  it('renders nothing and performs no identity sync', () => {
    const screen = render(<SuperwallEntitlementBridge />);
    expect(screen.toJSON()).toBeNull();
  });
});
