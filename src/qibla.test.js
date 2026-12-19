import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeQiblaBearing, getCardinalDirection, getCompassHeading } from './qibla.js';

test('computes a north-zero Qibla bearing from a known location', () => {
  assert.equal(computeQiblaBearing(21.4225, 39.8262), 0);
  assert.equal(computeQiblaBearing(28.6139, 77.209), 266.6);
});

test('maps bearings to localized cardinal directions with wraparound', () => {
  assert.equal(getCardinalDirection(0).en, 'North (N)');
  assert.equal(getCardinalDirection(359).en, 'North (N)');
  assert.equal(getCardinalDirection(90).en, 'East (E)');
});

test('reads iOS compass heading and absolute device orientation', () => {
  assert.equal(getCompassHeading({ webkitCompassHeading: 42, alpha: 318 }), 42);
  assert.equal(getCompassHeading({ alpha: 90, absolute: true }, 90), 0);
  assert.equal(getCompassHeading({ webkitCompassHeading: 42, webkitCompassAccuracy: -1 }), null);
});

test('ignores device orientation that is not referenced to north', () => {
  assert.equal(getCompassHeading({ alpha: 90, absolute: false }), null);
  assert.equal(getCompassHeading({ alpha: null, absolute: true }), null);
});
