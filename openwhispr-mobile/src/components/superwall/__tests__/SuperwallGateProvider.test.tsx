import React from 'react';
import { Text } from 'react-native';
import { render } from '@testing-library/react-native';
import { SuperwallGateProvider } from '@/components/superwall/SuperwallGateProvider';

describe('SuperwallGateProvider (offline fork)', () => {
  it('renders children directly without paywall gating', () => {
    const screen = render(
      <SuperwallGateProvider>
        <Text>gate-child</Text>
      </SuperwallGateProvider>,
    );
    expect(screen.getByText('gate-child')).toBeTruthy();
  });
});
