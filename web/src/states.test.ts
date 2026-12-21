import { describe, expect, it } from 'vitest';
import { alertsCard, CARD_SNOOZE_MS, followToday, listState, loginMessage, memberGate, phonesLabel } from './states';
import { nextDay, prevDay, startOfDay } from './time';

describe('member gate', () => {
  it('no signal (a cache-only answer, or an unavailable error) is unknown, never "not in the household"', () => {
    expect(memberGate({ exists: false, fromCache: true })).toBe('unknown');
    expect(memberGate({ error: 'unavailable' })).toBe('unknown');
  });
  it('only the server saying the doc is missing, or a permission error, is a denial', () => {
    expect(memberGate({ exists: false, fromCache: false })).toBe('denied');
    expect(memberGate({ error: 'permission-denied' })).toBe('denied');
    expect(memberGate({ exists: true, fromCache: true })).toBe('member');
  });
});

describe('login messages', () => {
  it('a network failure says no connection, not a wrong code', () => {
    expect(loginMessage('auth/network-request-failed')).toMatch(/^No connection/);
    expect(loginMessage(undefined, false)).toMatch(/^No connection/);
  });
  it('rate limiting says wait; only a rejected credential says the code is wrong', () => {
    expect(loginMessage('auth/too-many-requests')).toMatch(/^Too many tries/);
    expect(loginMessage('auth/invalid-credential')).toBe("That code isn't right.");
    expect(loginMessage('auth/wrong-password')).toBe("That code isn't right.");
    expect(loginMessage('auth/internal-error')).toBe("Couldn't sign in (internal-error). Try again.");
  });
});

describe('list state', () => {
  it('an error is never an empty day, and an empty day from the saved copy is not "nobody came"', () => {
    expect(listState(null, 'permission-denied', false, false)).toBe('error');
    expect(listState([], null, true, true)).toBe('offline-empty');
    expect(listState([], null, false, false)).toBe('empty');
    expect(listState(null, null, false, false)).toBe('loading');
    expect(listState([1], null, true, true)).toBe('list');
  });
  it('online, the saved copy answering empty first (before the server) is still loading, not "no visits saved"', () => {
    expect(listState([], null, true, false)).toBe('loading');
  });
});

describe('alerts card', () => {
  const now = 1_000 * CARD_SNOOZE_MS;
  it('off or dropped: always shown until subscribed; nothing when on, opted out or unknown', () => {
    expect(alertsCard({ state: 'off' }, { state: 'off', at: now }, now)).toBe('off');
    expect(alertsCard({ state: 'gone' }, null, now)).toBe('gone');
    expect(alertsCard({ state: 'on' }, null, now)).toBeNull();
    expect(alertsCard({ state: 'off', optOut: true }, null, now)).toBeNull();
    expect(alertsCard({ state: 'unknown' }, null, now)).toBeNull();
  });
  it('a Safari tab says alerts need the Home Screen, so the dismissed install sheet is not the only word', () => {
    expect(alertsCard({ state: 'install' }, null, now)).toBe('install');
  });
  it('install or denied can be put away for 30 days, or until the state changes', () => {
    expect(alertsCard({ state: 'denied' }, { state: 'denied', at: now - 1 }, now)).toBeNull();
    expect(alertsCard({ state: 'denied' }, { state: 'denied', at: now - CARD_SNOOZE_MS }, now)).toBe('denied');
    expect(alertsCard({ state: 'denied' }, { state: 'install', at: now }, now)).toBe('denied');
    expect(alertsCard({ state: 'install' }, { state: 'install', at: now }, now)).toBeNull();
  });
});

describe('midnight', () => {
  it('a view on today follows to the new day; a view on an older day stays put', () => {
    const today = startOfDay(new Date(2026, 11, 20, 23, 59).getTime());
    const tomorrow = nextDay(today);
    expect(followToday(today, today, tomorrow)).toBe(tomorrow);
    expect(followToday(prevDay(today), today, tomorrow)).toBe(prevDay(today));
  });
});

describe('phones label', () => {
  it('counts phones', () => {
    expect(phonesLabel(0)).toBe('No phones get alerts yet.');
    expect(phonesLabel(1)).toBe('1 phone gets alerts.');
    expect(phonesLabel(3)).toBe('3 phones get alerts.');
  });
});
