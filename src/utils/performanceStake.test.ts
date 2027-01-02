import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PERFORMANCE_STAKE_DEFAULT,
  PERFORMANCE_STAKE_STORAGE_KEY,
  loadPerformanceStake,
  parsePerformanceStake,
  savePerformanceStake,
} from './performanceStake.ts';

test('performance stake defaults to 5,000 and parses positive amounts', () => {
  assert.equal(PERFORMANCE_STAKE_DEFAULT, 5000);
  assert.equal(parsePerformanceStake('5000'), 5000);
  assert.equal(parsePerformanceStake(' 1250.5 '), 1250.5);
  assert.equal(parsePerformanceStake(''), null);
  assert.equal(parsePerformanceStake('0'), null);
  assert.equal(parsePerformanceStake('-50'), null);
  assert.equal(parsePerformanceStake('abc'), null);
});

test('performance stake loads the default without storage and persists when available', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    },
  });

  try {
    assert.equal(loadPerformanceStake(), 5000);
    savePerformanceStake(2500);
    assert.equal(store.get(PERFORMANCE_STAKE_STORAGE_KEY), '2500');
    assert.equal(loadPerformanceStake(), 2500);
    savePerformanceStake(0);
    assert.equal(loadPerformanceStake(), 2500);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
