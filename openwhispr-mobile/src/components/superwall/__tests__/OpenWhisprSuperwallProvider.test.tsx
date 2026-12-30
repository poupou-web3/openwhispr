import React from 'react';
import { Text } from 'react-native';
import { render } from '@testing-library/react-native';
import { OpenWhisprSuperwallProvider } from '@/components/superwall/OpenWhisprSuperwallProvider';

describe('OpenWhisprSuperwallProvider (offline fork)', () => {
  it('renders children directly without Superwall', () => {
    const screen = render(
      <OpenWhisprSuperwallProvider>
        <Text>child-content</Text>
      </OpenWhisprSuperwallProvider>,
    );
    expect(screen.getByText('child-content')).toBeTruthy();
  });
});
