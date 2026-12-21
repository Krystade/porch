import { describe, expect, it } from 'vitest';
import { followToday, isNetworkCode, listState, loginMessage, memberGate, phonesLabel } from './states';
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
  it('an error is never an empty day, and a cache-only empty day is not "nobody came"', () => {
    expect(listState(null, 'permission-denied', false)).toBe('error');
    expect(listState([], null, true)).toBe('offline-empty');
    expect(listState([], null, false)).toBe('empty');
    expect(listState(null, null, false)).toBe('loading');
    expect(listState([1], null, true)).toBe('list');
  });
  it('network codes', () => {
    expect(isNetworkCode('unavailable')).toBe(true);
    expect(isNetworkCode('permission-denied')).toBe(false);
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
