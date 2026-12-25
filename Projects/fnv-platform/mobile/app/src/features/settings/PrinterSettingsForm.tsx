import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { usePrinterSettings, type PrinterMode } from '../../core/printer/printerSettings';
import { FieldInput } from '../../core/ui/FieldInput';
import { Segmented } from '../../core/ui/Segmented';
import { spacing } from '../../core/ui/tokens';

/**
 * Printer mode and address, on its own so it can be reached from more than one
 * place. It used to live only inside the print panel — collapsed, three taps
 * into a packed work-order line — which meant the one setting that decides
 * whether labels reach a printer at all was effectively hidden. It is stored
 * per device, so every phone needs it set once.
 */
export function PrinterSettingsForm() {
  const { t } = useLanguage();
  const { settings, save } = usePrinterSettings();
  // Kept as text while typing: a partly typed port ("91") must not be saved as
  // the live value, or the next print goes to the wrong socket.
  const [portText, setPortText] = useState<string | null>(null);

  const setMode = (mode: PrinterMode) => void save({ ...settings, mode });

  return (
    <View style={styles.body}>
      <Segmented<PrinterMode>
        options={[
          { value: 'preview', label: t('printerModePreview') },
          { value: 'tcp', label: t('printerModeTcp') },
        ]}
        value={settings.mode}
        onChange={setMode}
        testID="printer-mode"
      />
      {settings.mode === 'tcp' ? (
        <>
          <FieldInput
            label={t('printerHost')}
            value={settings.host}
            onChangeText={(host) => void save({ ...settings, host })}
            keyboardType="numbers-and-punctuation"
            testID="printer-host"
          />
          <FieldInput
            label={t('printerPort')}
            value={portText ?? String(settings.port)}
            onChangeText={(text) => {
              setPortText(text);
              const port = Number(text.trim());
              if (Number.isInteger(port) && port > 0) {
                void save({ ...settings, port });
              }
            }}
            keyboardType="number-pad"
            testID="printer-port"
          />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: {
    gap: spacing.sm,
  },
});

export default PrinterSettingsForm;
