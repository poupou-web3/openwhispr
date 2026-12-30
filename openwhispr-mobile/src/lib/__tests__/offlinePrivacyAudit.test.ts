import fs from 'fs';
import path from 'path';

const MOBILE_ROOT = path.resolve(__dirname, '../../..');

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      results.push(...walkFiles(full));
    } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe('offline privacy audit', () => {
  it('removes all tracking, advertising, crash reporting, paywall, and OTA SDK dependencies', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(MOBILE_ROOT, 'package.json'), 'utf8'));
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const removed of [
      '@sentry/react-native',
      'react-native-appsflyer',
      'expo-tracking-transparency',
      'react-native-purchases',
      'expo-superwall',
      'expo-updates',
    ]) {
      expect(allDeps[removed]).toBeUndefined();
    }
  });

  it('disables OTA updates and declares zero tracking in app.base.json', () => {
    const appBase = JSON.parse(fs.readFileSync(path.join(MOBILE_ROOT, 'app.base.json'), 'utf8'));
    expect(appBase.expo.updates).toEqual({ enabled: false, checkAutomatically: 'NEVER' });
    expect(appBase.expo.ios.privacyManifests.NSPrivacyTracking).toBe(false);
    expect(appBase.expo.ios.privacyManifests.NSPrivacyTrackingDomains).toEqual([]);
    expect(appBase.expo.ios.privacyManifests.NSPrivacyCollectedDataTypes).toEqual([]);
    const pluginsText = JSON.stringify(appBase.expo.plugins);
    expect(pluginsText).not.toMatch(/sentry|appsflyer|tracking-transparency|withAppDelegateLinks/i);
  });

  it('contains zero runtime imports of removed SDKs or Dub/Expo update endpoints', () => {
    const forbidden =
      /from\s+['"](@sentry\/react-native|react-native-appsflyer|expo-tracking-transparency|react-native-purchases|expo-superwall|expo-updates)['"]|require\(['"](@sentry\/react-native|react-native-appsflyer|expo-tracking-transparency|react-native-purchases|expo-superwall|expo-updates)['"]\)|api\.dub\.co|u\.expo\.dev|anonymousClient\(|signIn\.anonymous\(|(?<!function\s)signInAnonymously\(/;
    const files = [
      ...walkFiles(path.join(MOBILE_ROOT, 'app')),
      ...walkFiles(path.join(MOBILE_ROOT, 'src')),
      path.join(MOBILE_ROOT, 'metro.config.js'),
    ];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      expect({ file: path.relative(MOBILE_ROOT, file), matched: forbidden.test(content) }).toEqual({
        file: path.relative(MOBILE_ROOT, file),
        matched: false,
      });
    }
  });

  it('defaults usage analytics and cloud backup off', () => {
    const usage = fs.readFileSync(path.join(MOBILE_ROOT, 'src/lib/usageAnalytics.ts'), 'utf8');
    expect(usage).toContain('return false;');
    const config = fs.readFileSync(path.join(MOBILE_ROOT, 'src/store/useConfigStore.ts'), 'utf8');
    expect(config).toContain('usageAnalyticsEnabled: false');
    expect(config).toContain('cloudBackupEnabled: false');
    expect(config).toContain("defaultMode: 'private'");
  });
});
