import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useState } from 'react';
import { PreviewTransport, TcpTransport, type PrinterTransport } from './transport';

const STORAGE_KEY = 'fnv.printer.settings';

export type PrinterMode = 'preview' | 'tcp';

export interface PrinterSettings {
  mode: PrinterMode;
  host: string;
  port: number;
}

export const DEFAULT_PRINTER_SETTINGS: PrinterSettings = {
  mode: 'preview',
  host: '',
  port: 9100,
};

function normalize(raw: unknown): PrinterSettings {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const mode: PrinterMode = record.mode === 'tcp' ? 'tcp' : 'preview';
  const host = typeof record.host === 'string' ? record.host : '';
  const port =
    typeof record.port === 'number' && Number.isInteger(record.port) && record.port > 0
      ? record.port
      : DEFAULT_PRINTER_SETTINGS.port;
  return { mode, host, port };
}

export async function loadPrinterSettings(): Promise<PrinterSettings> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PRINTER_SETTINGS };
    return normalize(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PRINTER_SETTINGS };
  }
}

export async function savePrinterSettings(settings: PrinterSettings): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(normalize(settings)));
}

/**
 * Transport for the persisted settings. TCP without a host falls back to
 * preview rather than failing a print with a useless connection error.
 */
export function transportForSettings(settings: PrinterSettings): PrinterTransport {
  if (settings.mode === 'tcp' && settings.host.trim()) {
    return new TcpTransport(settings.host.trim(), settings.port);
  }
  return new PreviewTransport();
}

/** AsyncStorage-backed printer settings for the print UI. */
export function usePrinterSettings(): {
  settings: PrinterSettings;
  loaded: boolean;
  save: (next: PrinterSettings) => Promise<void>;
} {
  const [settings, setSettings] = useState<PrinterSettings>(DEFAULT_PRINTER_SETTINGS);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadPrinterSettings()
      .then((stored) => {
        if (!cancelled) {
          setSettings(stored);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const save = useCallback(async (next: PrinterSettings) => {
    setSettings(next);
    try {
      await savePrinterSettings(next);
    } catch {
      // Keep the in-memory value even if persistence fails.
    }
  }, []);

  return { settings, loaded, save };
}
