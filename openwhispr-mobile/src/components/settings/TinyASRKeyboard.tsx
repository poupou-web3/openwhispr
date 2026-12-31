import { requireOptionalNativeModule } from 'expo-modules-core';
import React, { useCallback, useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { SettingsRow, SettingsSection } from '@/components/ui/SettingsSection';

type Status = {
  selected: string;
  remainingMB: Record<string, number>;
  installedBytes?: number;
  installedLanguages?: string[];
  autoReady?: boolean;
  usePersonalVocabulary?: boolean;
  vocabularyCount?: number;
};

const native = requireOptionalNativeModule<{
  manage(action: string, language: string): Promise<Status>;
}>('TinyASR');

export function TinyASRKeyboard(): React.JSX.Element | null {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);

  const manage = useCallback(async (action: string, language = '') => {
    if (!native) return;
    setBusy(true);
    try {
      setStatus(await native.manage(action, language));
    } catch {
      if (action !== 'status') {
        Alert.alert(
          'TinyASR',
          'Could not update the keyboard language pack. Your previous selection is unchanged.',
        );
      }
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void manage('status');
  }, [manage]);

  if (!status) return null;
  const { remainingMB, selected, installedLanguages = [], installedBytes = 0 } = status;
  const installedMB = (installedBytes / 1_000_000).toFixed(1);
  const distinctPacks = new Set(
    installedLanguages.map((lang) => (lang === "fr" ? "fr-de" : "en-es-it-pt"))
  ).size;

  return (
    <SettingsSection
      title={`TinyASR · offline keyboard${installedBytes > 0 ? ` (${installedMB} MB)` : ''}`}
    >
      <SettingsRow
        title="Use the normal keyboard engine"
        description="TinyASR runs offline with zero network calls during dictation. Raw audio stays in memory only and history is disabled."
        icon={selected ? 'circle' : 'checkmark.circle.fill'}
        mdIcon={selected ? 'Circle' : 'CircleCheck'}
        disabled={busy}
        onPress={() => void manage('select')}
      />
      {(
        [
          ['fr', 'French'],
          ['en', 'English'],
          ['es', 'Spanish'],
          ['auto', 'Auto (TinyLID)'],
        ] as const
      ).map(([code, title]) => {
        if (code === 'es' && (remainingMB.en ?? 1) > 0) return null;
        if (code === 'auto' && distinctPacks < 2) return null;
        const missingMB = remainingMB[code] ?? 0;
        const displayTitle = code === 'en' && missingMB > 0 ? 'English + Spanish (shared)' : title;
        const description =
          missingMB > 0
            ? `Download ${missingMB.toFixed(2)} MB`
            : selected === code
              ? 'Active for keyboard dictation'
              : 'Use this language';
        return (
          <SettingsRow
            key={code}
            title={displayTitle}
            description={description}
            icon={selected === code ? 'checkmark.circle.fill' : 'circle'}
            mdIcon={selected === code ? 'CircleCheck' : 'Circle'}
            disabled={busy}
            onPress={() => void manage(missingMB > 0 ? 'install' : 'select', code)}
          />
        );
      })}
      {(['fr', 'en', 'auto'] as const).map((code) => {
        const present = (remainingMB[code] ?? 1) === 0;
        const inUse =
          selected === 'auto'
            ? true
            : code === 'en'
              ? selected === 'en' || selected === 'es'
              : selected === code;
        if (!present || inUse) return null;
        const label =
          code === 'fr'
            ? 'Delete French pack'
            : code === 'auto'
              ? 'Delete TinyLID pack'
              : 'Delete English + Spanish pack';
        return (
          <SettingsRow
            key={'remove-' + code}
            title={label}
            icon="trash"
            mdIcon="Trash2"
            disabled={busy}
            onPress={() => void manage('remove', code)}
          />
        );
      })}
      {status.usePersonalVocabulary ? (
        <SettingsRow
          title="Erase TinyASR personal vocabulary"
          description={`${status.vocabularyCount ?? 0} opt-in terms stored locally`}
          icon="trash"
          mdIcon="Trash2"
          disabled={busy}
          onPress={() => void manage('clearVocabulary')}
        />
      ) : null}
    </SettingsSection>
  );
}
