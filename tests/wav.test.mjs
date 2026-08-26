// Unit tests for the compiled WAV encoder (dist/audio/wav.js).
// Run after `npm run build` via `npm test` (node:test, zero dependencies).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audioBufferToWav } from '../dist/audio/wav.js';

// Minimal AudioBuffer stand-in: mono or stereo Float32 channels.
function fakeBuffer(channels, sampleRate = 44100) {
  const datas = channels.map((c) => Float32Array.from(c));
  return {
    numberOfChannels: channels.length,
    sampleRate,
    length: channels.length ? datas[0].length : 0,
    getChannelData: (i) => datas[i],
  };
}

function readAscii(view, offset, len) {
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(view.getUint8(offset + i));
  return s;
}

test('encodes a valid 16-bit PCM RIFF/WAVE header', () => {
  const blob = audioBufferToWav(fakeBuffer([[0, 0.5, -0.5]]));
  blob.arrayBuffer().then((ab) => {
    const view = new DataView(ab);
    assert.equal(ab.byteLength, 44 + 3 * 2); // header + 3 mono samples
    assert.equal(readAscii(view, 0, 4), 'RIFF');
    assert.equal(view.getUint32(4, true), 36 + 3 * 2);
    assert.equal(readAscii(view, 8, 4), 'WAVE');
    assert.equal(readAscii(view, 12, 4), 'fmt ');
    assert.equal(view.getUint16(20, true), 1); // linear PCM
    assert.equal(view.getUint16(22, true), 1); // mono
    assert.equal(view.getUint32(24, true), 44100);
    assert.equal(readAscii(view, 36, 4), 'data');
    assert.equal(view.getUint32(40, true), 3 * 2);
  });
});

test('clamps out-of-range samples and converts to int16 LE', () => {
  const blob = audioBufferToWav(fakeBuffer([[1.5, -1.5, 0.25]]));
  return blob.arrayBuffer().then((ab) => {
    const view = new DataView(ab);
    assert.equal(view.getInt16(44, true), 0x7fff); // clamped high
    assert.equal(view.getInt16(46, true), -0x8000); // clamped low
    assert.ok(Math.abs(view.getInt16(48, true) - 0.25 * 0x7fff) <= 1);
  });
});

test('stereo input interleaves channel frames', () => {
  const blob = audioBufferToWav(fakeBuffer([[1, -1], [-1, 1]]));
  return blob.arrayBuffer().then((ab) => {
    const view = new DataView(ab);
    assert.equal(view.getUint16(22, true), 2);
    assert.equal(view.getInt16(44, true), 0x7fff); // L frame 0
    assert.equal(view.getInt16(46, true), -0x8000); // R frame 0
    assert.equal(view.getInt16(48, true), -0x8000); // L frame 1
    assert.equal(view.getInt16(50, true), 0x7fff); // R frame 1
  });
});
