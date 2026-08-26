// Headless engine tests: pattern/playlist/loop/swing/history logic without a
// Web Audio context (the AudioEngine only touches `window` inside
// ensureContext, which none of these paths call). Runs against dist/.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AudioEngine } from '../dist/audio/engine.js';

function fresh() {
  const e = new AudioEngine();
  e.setBpm(120);
  return e;
}

test('starts with one empty pattern and 5 tracks', () => {
  const e = fresh();
  assert.equal(e.tracks.length, 5);
  assert.equal(e.patterns.length, 1);
  assert.equal(e.currentPatternIndex, 0);
  assert.ok(e.patterns[0].tracks.every((t) => t.pattern.every((s) => s === false)));
});

test('toggleStep / setStepVelocity edit the live pattern in place', () => {
  const e = fresh();
  e.toggleStep(0, 3);
  assert.equal(e.tracks[0].pattern[3], true);
  e.toggleStep(0, 3);
  assert.equal(e.tracks[0].pattern[3], false);
  e.setStepVelocity(1, 5, 2); // clamped high
  assert.equal(e.tracks[1].velocity[5], 1);
  e.setStepVelocity(1, 5, -3); // clamped low
  assert.equal(e.tracks[1].velocity[5], 0);
});

test('pattern add/duplicate/delete keeps playlist references consistent', () => {
  const e = fresh();
  e.addPattern();
  e.addPattern();
  assert.equal(e.patterns.length, 3);
  assert.equal(e.currentPatternIndex, 2);

  // Arrange: P1 in bar 0, P3 in bar 1.
  e.switchPattern(0);
  e.setPlaylistCell(0, 0);
  e.setPlaylistCell(1, 2);

  // Delete P2 (between them): P3 shifts down to index 1.
  e.deletePattern(1);
  assert.equal(e.playlist[0], 0);
  assert.equal(e.playlist[1], 1);
  assert.equal(e.patterns.length, 2);

  // Deleting down to the last pattern is refused.
  e.deletePattern(0);
  e.deletePattern(0);
  assert.equal(e.patterns.length, 1);
});

test('movePlaylistClip moves and swaps', () => {
  const e = fresh();
  e.addPattern();
  e.setPlaylistCell(0, 0);
  e.setPlaylistCell(2, 1);
  e.movePlaylistClip(0, 4); // move to free slot
  assert.equal(e.playlist[0], undefined);
  assert.equal(e.playlist[4], 0);
  e.movePlaylistClip(4, 2); // swap with occupied slot
  assert.equal(e.playlist[2], 0);
  assert.equal(e.playlist[4], 1);
});

test('loop region wraps playback within [start, end)', () => {
  const e = fresh();
  for (let b = 0; b < 8; b++) e.playlist[b] = 0;
  e.loopEnabled = true;
  e.setLoopRegion(2, 5); // region covers bars 2..4
  // absBar counts bars since transport start; playback begins at loopStart.
  assert.equal(e._barInLoop(0), 2);
  assert.equal(e._barInLoop(1), 3);
  assert.equal(e._barInLoop(2), 4);
  assert.equal(e._barInLoop(3), 2); // wraps
  assert.equal(e._barInLoop(6), 2);
  assert.equal(e._barInLoop(8), 4);

  // Looping off plays the arrangement straight from bar 0.
  e.loopEnabled = false;
  assert.equal(e._barInLoop(5), 5);
});

test('swing offsets odd steps up to 1/3 of a step duration', () => {
  const e = fresh();
  assert.equal(e.stepDuration > 0, true);
  assert.equal(e._swingOffset(0), 0);
  assert.equal(e._swingOffset(2), 0);
  e.setSwing(1);
  assert.ok(Math.abs(e._swingOffset(1) - e.stepDuration / 3) < 1e-12);
  assert.ok(Math.abs(e._swingOffset(3) - e.stepDuration / 3) < 1e-12);
  e.setSwing(42); // clamped into 0..1
  assert.equal(e.swing, 1);
});

test('history: commit records changed gestures, undo restores them', async () => {
  const e = fresh();
  e.beginHistory();
  e.toggleStep(0, 0);
  e.commitHistory();
  assert.equal(e.canUndo, true);

  await e.undo();
  assert.equal(e.tracks[0].pattern[0], false);
  assert.equal(e.canRedo, true);

  await e.redo();
  assert.equal(e.tracks[0].pattern[0], true);
});

test('history: unchanged gestures create no entries', () => {
  const e = fresh();
  e.beginHistory();
  e.commitHistory(); // nothing changed
  assert.equal(e.canUndo, false);
});

test('serialize/deserialize round-trips project state', async () => {
  const e = fresh();
  e.toggleStep(0, 1);
  e.setTrackVolume(2, 0.5);
  e.setMasterVolume(0.66);
  e.setLimiterEnabled(true);
  e.setLimiterThreshold(-6);
  e.setSwing(0.5);
  e.addPattern();
  e.setPlaylistCell(3, 1);
  e.setLoopRegion(0, 4);

  const state = JSON.parse(JSON.stringify(e.serialize())); // as over localStorage
  const e2 = fresh();
  await e2.deserialize(state);

  assert.equal(e2.bpm, 120);
  assert.equal(e2.tracks[0].pattern[1], true);
  assert.equal(e2.tracks[2].volume, 0.5);
  assert.equal(e2.masterVolume, 0.66);
  assert.equal(e2.limiterEnabled, true);
  assert.equal(e2.limiterThreshold, -6);
  assert.equal(e2.swing, 0.5);
  assert.equal(e2.patterns.length, 2);
  assert.equal(e2.playlist[3], 1);
  assert.equal(e2.loopEnd, 4);
});

test('deserialize tolerates legacy saves without new fields', async () => {
  const e = fresh();
  await e.deserialize({
    version: 2,
    bpm: 100,
    tracks: [],
    currentPatternIndex: 0,
    playlist: [],
    patterns: [{ name: 'P', tracks: [] }],
  });
  assert.equal(e.swing, 0);
  assert.equal(e.masterVolume, 0.8);
  assert.equal(e.limiterEnabled, false);
  assert.equal(e.tracks[0].playbackRate, 1);
  assert.equal(e.bpm, 100);
});

test('pattern clipboard copies and overwrites the active pattern in place', () => {
  const e = fresh();
  assert.equal(e.canPastePattern(), false);

  // Build distinctive content on the current (empty) pattern.
  e.toggleStep(0, 4);
  e.setStepVelocity(0, 4, 0.7);
  e.tracks[0].pianoGrid[10][2] = 3;
  e.copyPattern();

  // Wipe the same pattern completely.
  e.clearTrackPattern(0);
  e.tracks[0].velocity.fill(1);
  e.tracks[0].pianoGrid.forEach((row) => row.fill(0));
  assert.equal(e.trackHasContent(0), false);

  // Paste restores everything, writing through the live references.
  e.pastePattern();
  assert.equal(e.tracks[0].pattern[4], true);
  assert.equal(e.tracks[0].velocity[4], 0.7);
  assert.equal(e.tracks[0].pianoGrid[10][2], 3);
  assert.equal(e.patterns[e.currentPatternIndex].tracks[0].pianoGrid[10][2], 3);

  // Clipboard survives switching; paste lands on whatever pattern is active.
  e.addPattern(); // P2 = copy of P1, now current
  e.clearTrackPattern(0);
  e.tracks[0].pianoGrid.forEach((row) => row.fill(0));
  e.pastePattern();
  assert.equal(e.tracks[0].pattern[4], true);
});

test('trackHasContent reflects pattern/grid/sample activity', () => {
  const e = fresh();
  // The step layer only sounds when a sample is loaded — stub one in.
  e.tracks[0].sample = { duration: 1 };
  assert.equal(e.trackHasContent(0), false);
  e.toggleStep(0, 0);
  assert.equal(e.trackHasContent(0), true);
  assert.equal(e.trackHasContent(1), false);

  // Piano grid activity counts too.
  const e2 = fresh();
  e2.tracks[3].pianoGrid[5][7] = 2;
  assert.equal(e2.trackHasContent(3), true);

  // Step on P2 but only empty P1 arranged -> silent in the region.
  const e3 = fresh();
  e3.addPattern();          // creates P2 as a copy, P2 is current
  e3.clearTrackPattern(0);  // make sure P2 is actually empty
  e3.tracks[0].sample = { duration: 1 };
  e3.toggleStep(0, 0);
  e3.switchPattern(0);
  e3.setPlaylistCell(0, 0); // arrange the still-empty P1
  assert.equal(e3.trackHasContent(0), false);
});

test('sample pitch clamps to -24..+12 semitones and round-trips', () => {
  const e = fresh();
  e.setSamplePitch(0, 12);
  assert.ok(Math.abs(e.tracks[0].playbackRate - 2) < 1e-9);
  assert.equal(e.samplePitchSemis(0), 12);

  e.setSamplePitch(0, -24);
  assert.ok(Math.abs(e.tracks[0].playbackRate - 0.25) < 1e-9);

  e.setSamplePitch(0, 99); // clamped high
  assert.equal(e.samplePitchSemis(0), 12);

  e.setSamplePitch(0, 3.6); // rounded to whole semitones
  assert.equal(e.tracks[0].playbackRate, Math.pow(2, 4 / 12));
});

test('setSampleReverse round-trips through serialize/deserialize', async () => {
  const e = fresh();
  e.setSampleReverse(2, true);
  assert.equal(e.tracks[2].reverse, true);
  // Toggling again flips back and keeps the flag in sync.
  e.setSampleReverse(2, false);
  assert.equal(e.tracks[2].reverse, false);
  e.setSampleReverse(2, true);

  const state = JSON.parse(JSON.stringify(e.serialize())); // as over localStorage
  assert.equal(state.tracks[2].reverse, true);
  const e2 = fresh();
  await e2.deserialize(state);
  assert.equal(e2.tracks[2].reverse, true);
});

test('legacy save without reverse defaults to false', async () => {
  const e = fresh();
  await e.deserialize({
    version: 2,
    bpm: 120,
    tracks: [],
    currentPatternIndex: 0,
    playlist: [],
    patterns: [{ name: 'P', tracks: [] }],
  });
  assert.equal(e.tracks[0].reverse, false);
});

test('_sampleBounds swaps the trim window under reverse', () => {
  const e = fresh();
  // Stub sample: _sampleBounds only reads track.sample?.duration.
  e.tracks[0].sample = { duration: 10 };
  e.setSampleTrim(0, 1, 3);
  assert.deepEqual(e._sampleBounds(e.tracks[0]), { start: 1, end: 3 });

  e.setSampleReverse(0, true);
  // Same trim measured from the tail of the audio.
  assert.deepEqual(e._sampleBounds(e.tracks[0]), { start: 7, end: 9 });
});

test('master bus setters clamp and persist', async () => {
  const e = fresh();
  e.setMasterVolume(2); // clamped high
  assert.equal(e.masterVolume, 1);
  e.setMasterVolume(-0.5); // clamped low
  assert.equal(e.masterVolume, 0);
  e.setLimiterThreshold(-99);
  assert.equal(e.limiterThreshold, -40);

  e.setMasterVolume(0.9);
  e.setLimiterEnabled(true);
  e.setLimiterThreshold(-3);
  const state = JSON.parse(JSON.stringify(e.serialize()));
  const e2 = fresh();
  await e2.deserialize(state);
  assert.equal(e2.masterVolume, 0.9);
  assert.equal(e2.limiterEnabled, true);
  assert.equal(e2.limiterThreshold, -3);
});

test('metronome toggle persists as a session preference', async () => {
  const e = fresh();
  assert.equal(e.metronome, false);
  e.toggleMetronome();
  assert.equal(e.metronome, true);
  const state = JSON.parse(JSON.stringify(e.serialize()));
  const e2 = fresh();
  await e2.deserialize(state);
  assert.equal(e2.metronome, true);
});

test('setLoopRegion keeps at least one bar and orders start < end', () => {
  const e = fresh();
  e.setLoopRegion(5, 5); // empty range -> collapses to a single bar
  assert.deepEqual([e.loopStart, e.loopEnd], [4, 5]);
  e.setLoopRegion(8, 3); // inverted -> start clamps below end
  assert.deepEqual([e.loopStart, e.loopEnd], [2, 3]);
});

test('assigning a clip beyond the loop end extends the region', () => {
  const e = fresh();
  for (let b = 0; b < 4; b++) e.playlist[b] = 0;
  e.loopEnabled = true;
  const before = e.loopEnd;
  e.setPlaylistCell(9, 0);
  assert.equal(e.loopEnd, Math.max(before, 10));
});

test('shiftTrackPattern rotates steps and their accents together', () => {
  const e = fresh();
  e.toggleStep(0, 15);
  e.setStepVelocity(0, 15, 0.45);
  e.shiftTrackPattern(0, 1); // last step wraps to the front
  assert.equal(e.tracks[0].pattern[0], true);
  assert.equal(e.tracks[0].pattern[15], false);
  assert.equal(e.tracks[0].velocity[0], 0.45);
  e.shiftTrackPattern(0, -1); // and back
  assert.equal(e.tracks[0].pattern[15], true);
  assert.equal(e.tracks[0].velocity[15], 0.45);
});

test('randomizeTrackAccents only touches active steps', () => {
  const e = fresh();
  const levels = [1, 0.7, 0.45];
  e.toggleStep(0, 2);
  e.toggleStep(0, 7);
  e.randomizeTrackAccents(0);
  for (let s = 0; s < 16; s++) {
    if (s === 2 || s === 7) {
      assert.ok(levels.includes(e.tracks[0].velocity[s]), `step ${s} got a valid accent`);
    } else {
      assert.equal(e.tracks[0].velocity[s], 1, `inactive step ${s} stays default`);
    }
  }
});

test('_stepSourceForBar follows the playlist or falls back to the live pattern', () => {
  const e = fresh();
  // Empty playlist: the live track data IS the source.
  assert.equal(e._stepSourceForBar(1, 3), e.tracks[1]);

  e.addPattern(); // P2 current; make it distinctive
  e.toggleStep(0, 6);
  e.switchPattern(0);
  e.setPlaylistCell(2, 1); // bar 2 plays P2
  assert.equal(e._stepSourceForBar(0, 2).pattern[6], true);
  assert.equal(e._stepSourceForBar(0, 0), null); // unarranged slot -> silence
});

test('v1 legacy projects wrap per-track pattern/pianoGrid into one pattern', async () => {
  const e = fresh();
  await e.deserialize({
    version: 2,
    bpm: 96,
    tracks: [
      { name: 'Kick', pattern: [true, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false] },
      { name: 'Snare', pianoGrid: [[], [], [], [], [], [], [], [], [], [], [], [1, 2]] },
    ],
    currentPatternIndex: 0,
    playlist: [],
  });
  assert.equal(e.patterns.length, 1);
  assert.equal(e.tracks[0].pattern[0], true);
  assert.equal(e.tracks[1].pianoGrid[11][0], 1);
  assert.equal(e.bpm, 96);
});

test('insert effect chains survive a serialize/deserialize round-trip', async () => {
  const e = fresh();
  e.addEffect(0, 'reverb');
  e.addEffect(0, 'delay');
  e.setEffectParam(0, 0, 'mix', 0.55);
  e.setEffectParam(0, 1, 'feedback', 0.6);
  e.moveEffect(0, 1, 0); // delay first now

  const state = JSON.parse(JSON.stringify(e.serialize()));
  const e2 = fresh();
  await e2.deserialize(state);
  const fx = e2.tracks[0].effects;
  assert.equal(fx.length, 2);
  assert.equal(fx[0].type, 'delay');
  assert.equal(fx[0].feedback, 0.6);
  assert.equal(fx[1].type, 'reverb');
  assert.equal(fx[1].mix, 0.55);
});

test('clearProject resets transport state to factory defaults', async () => {
  const e = fresh();
  e.setBpm(180);
  e.setSwing(0.8);
  e.setMasterVolume(0.3);
  e.setLimiterEnabled(true);
  e.toggleStep(0, 0);
  e.addPattern();
  e.setPlaylistCell(0, 1);

  e.clearProject();
  assert.equal(e.bpm, 124);
  assert.equal(e.swing, 0);
  assert.equal(e.masterVolume, 0.8);
  assert.equal(e.limiterEnabled, false);
  assert.equal(e.patterns.length, 1);
  assert.equal(e.playlist.length, 0);
  assert.equal(e.tracks[0].pattern[0], false);
});

test('mute forces silence even under solo, solo isolates other tracks', () => {
  const e = fresh();
  // Solo track 0: everyone else is silent.
  e.toggleSolo(0);
  assert.equal(e._effectiveVolume(0), e.tracks[0].volume);
  assert.equal(e._effectiveVolume(1), 0);
  // Muting the soloed track still silences it.
  e.toggleMute(0);
  assert.equal(e._effectiveVolume(0), 0);
  // No solo: mute alone silences.
  e.toggleSolo(0);
  assert.equal(e._effectiveVolume(1), e.tracks[1].volume);
  e.toggleMute(1);
  assert.equal(e._effectiveVolume(1), 0);
});

test('captureNoteLive quantizes into the current pattern grid', () => {
  const e = fresh();
  // 2.4 steps in -> nearest step 2; ends at 5.6 -> length round(5.6)-round(2.4) = 4.
  assert.equal(e.captureNoteLive(0, 71, 2.4, 5.6, 0.8), true);
  assert.equal(e.tracks[0].pianoGrid[0][2], 4);   // midi 71 = pitch row 0
  assert.equal(e.tracks[0].velocity[2], 0.8);

  // Low C3 = midi 48 -> bottom row.
  e.captureNoteLive(1, 48, 0, 1);
  assert.equal(e.tracks[1].pianoGrid[23][0], 1);

  // Out-of-range pitches are ignored.
  assert.equal(e.captureNoteLive(0, 90, 0, 1), false);
  assert.equal(e.captureNoteLive(0, 20, 0, 1), false);

  // Non-finite fractions rejected; minimum length is one step.
  assert.equal(e.captureNoteLive(0, 60, NaN, 3), false);
  e.captureNoteLive(0, 60, 7.7, 7.9);
  assert.equal(e.tracks[0].pianoGrid[11][8], 1);
});

test('recording take is a single undo entry only when notes were captured', () => {
  const e = fresh();
  e.toggleRecording();          // arm
  assert.equal(e.isRecording, true);
  assert.equal(e.canUndo, false);
  e.toggleRecording();          // disarm without capturing -> no history entry
  assert.equal(e.canUndo, false);

  e.toggleRecording();
  e.captureNoteLive(0, 65, 0.2, 2.1, 0.9);
  e.toggleRecording();          // commit the take
  assert.equal(e.canUndo, true);
  assert.equal(e.isRecording, false);
});

test('stopping the transport while armed commits and disarms', () => {
  const e = fresh();
  e.toggleRecording();
  e.isPlaying = true;           // simulate running transport (headless)
  e._liveStepFraction;          // touch internals indirectly below
  e.captureNoteLive(2, 60, 0, 1.4, 1);
  e.stopTransport();
  assert.equal(e.isRecording, false);
  assert.equal(e.canUndo, true);
  assert.equal(e.tracks[2].pianoGrid[11][0], 1);
});
