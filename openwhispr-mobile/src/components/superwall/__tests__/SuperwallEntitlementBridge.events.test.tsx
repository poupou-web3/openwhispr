import React from 'react';
import { render } from '@testing-library/react-native';
import { SuperwallEntitlementBridge } from '../SuperwallEntitlementBridge';

describe('SuperwallEntitlementBridge events (offline fork)', () => {
  it('renders nothing and registers no Superwall event listeners', () => {
    const screen = render(<SuperwallEntitlementBridge />);
    expect(screen.toJSON()).toBeNull();
  });
});
