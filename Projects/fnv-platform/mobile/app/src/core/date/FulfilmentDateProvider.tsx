import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { shiftedISO, todayISO } from '../util/date';

/**
 * The fulfilment date every operational screen works against.
 *
 * The marketplaces send an indent dated for the day it must reach the stores,
 * and the warehouse buys, grades and packs against it the day BEFORE. So the
 * day staff are working on is normally tomorrow's, not today's — screens that
 * hardcoded today showed an empty board on a busy afternoon.
 *
 * It lives in one context rather than per screen so a supervisor who steps to
 * another day on the buy screen sees that same day on packing and dispatch;
 * having each screen hold its own date is how you get two people reading
 * different numbers for what they both call "the list".
 */

interface FulfilmentDateValue {
  date: string;
  setDate: (iso: string) => void;
  step: (days: number) => void;
  /** True when the selected day is the default (tomorrow's fulfilment). */
  isDefault: boolean;
}

const FulfilmentDateContext = createContext<FulfilmentDateValue | null>(null);

/** The day the warehouse is preparing for: tomorrow's fulfilment date. */
export function defaultFulfilmentDate(): string {
  return shiftedISO(1);
}

export function FulfilmentDateProvider({ children }: { children: React.ReactNode }) {
  const [date, setDate] = useState(defaultFulfilmentDate);

  const step = useCallback((days: number) => {
    setDate((current) => {
      const d = new Date(`${current}T12:00:00`);
      d.setDate(d.getDate() + days);
      const month = `${d.getMonth() + 1}`.padStart(2, '0');
      const day = `${d.getDate()}`.padStart(2, '0');
      return `${d.getFullYear()}-${month}-${day}`;
    });
  }, []);

  const value = useMemo(
    () => ({ date, setDate, step, isDefault: date === defaultFulfilmentDate() }),
    [date, step],
  );

  return (
    <FulfilmentDateContext.Provider value={value}>{children}</FulfilmentDateContext.Provider>
  );
}

export function useFulfilmentDate(): FulfilmentDateValue {
  const ctx = useContext(FulfilmentDateContext);
  if (!ctx) {
    throw new Error('useFulfilmentDate must be used inside a FulfilmentDateProvider');
  }
  return ctx;
}

/** Human label for a fulfilment date: "Today", "Tomorrow", or "Thu 23 Jul". */
export function fulfilmentDateLabel(iso: string): string {
  if (iso === todayISO()) return 'Today';
  if (iso === shiftedISO(1)) return 'Tomorrow';
  if (iso === shiftedISO(-1)) return 'Yesterday';
  const d = new Date(`${iso}T12:00:00`);
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
}
