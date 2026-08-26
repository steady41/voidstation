// Live Controller module: play the selected track's synth from the computer
// keyboard or a Web MIDI device. Held notes use real note-on/note-off voices
// (attack -> decay -> sustain until release), unlike the fixed-length
// preview notes elsewhere in the UI.
//
// Computer keyboard mapping (relative to the octave readout):
//   Z S X D C V G B H N J M , L . ; /  -> chromatic notes C..E (+1 octave)
//   - / =                              -> octave down / up

import type { AudioEngine } from '../audio/engine.js';
import { makeBtn, makeReadout, makeTag } from './rack.js';
import { TRACK_NAMES } from './theme.js';

const KEY_SEMITONES: Record<string, number> = {
  z: 0, s: 1, x: 2, d: 3, c: 4, v: 5, g: 6,
  b: 7, h: 8, n: 9, j: 10, m: 11,
  ',': 12, l: 13, '.': 14, ';': 15, '/': 16,
};

const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);
const MIN_OCTAVE = 1;
const MAX_OCTAVE = 7;

interface MidiAccessLike extends MIDIAccess {}

export class Keys {
  private engine: AudioEngine;
  private body: HTMLElement;

  private trackIndex = 0;
  private octave = 4;
  private heldKeys = new Set<string>(); // computer keys currently held
  private heldMidi = new Set<number>(); // midi notes sounding via UI/MIDI
  private keyEls = new Map<number, HTMLElement>();

  private trackNameEl!: HTMLElement;
  private octaveEl!: HTMLElement;
  private kbdEl!: HTMLElement;
  private midiStatusEl!: HTMLElement;

  constructor(engine: AudioEngine, body: HTMLElement) {
    this.engine = engine;
    this.body = body;
    this.render();
    this.bindComputerKeyboard();
    void this.initMidi();
    this.engine.onStateChange(() => this.syncTrack());
  }

  setTrack(index: number) {
    this.trackIndex = index;
    this.syncTrack();
  }

  private render() {
    this.body.innerHTML = '';
    this.body.className = 'keys';

    const headRow = document.createElement('div');
    headRow.className = 'keys-head';

    this.trackNameEl = makeReadout('1. KICK', 'keys-track');
    this.midiStatusEl = makeReadout('MIDI …', 'keys-midi');

    const octGroup = document.createElement('div');
    octGroup.className = 'hw-group';
    octGroup.appendChild(makeTag('OCT'));
    const octRow = document.createElement('div');
    octRow.className = 'keys-oct';
    const down = makeBtn('−', 'keys-oct-btn');
    down.title = 'Octave down (shortcut: "-")';
    down.addEventListener('click', () => this.shiftOctave(-1));
    this.octaveEl = document.createElement('span');
    this.octaveEl.className = 'keys-oct-val mono';
    this.octaveEl.textContent = String(this.octave);
    const up = makeBtn('+', 'keys-oct-btn');
    up.title = 'Octave up (shortcut: "=")';
    up.addEventListener('click', () => this.shiftOctave(1));
    octRow.append(down, this.octaveEl, up);
    octGroup.appendChild(octRow);

    headRow.append(this.trackNameEl, octGroup, this.midiStatusEl);
    this.body.appendChild(headRow);

    // --- Visual keyboard: two octaves + a top C ---
    this.kbdEl = document.createElement('div');
    this.kbdEl.className = 'keys-kbd';
    const baseMidi = this.octaveBaseMidi();
    for (let i = 0; i < 25; i++) {
      const midi = baseMidi + i;
      const black = BLACK_KEYS.has(midi % 12);
      const key = document.createElement('button');
      key.type = 'button';
      key.className = `keys-key${black ? ' black' : ''}`;
      key.dataset.midi = String(midi);
      if (midi % 12 === 0) {
        const label = document.createElement('span');
        label.className = 'keys-key-label mono';
        label.textContent = `C${Math.floor(midi / 12) - 1}`;
        key.appendChild(label);
      }
      key.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.heldMidi.add(midi);
        key.classList.add('active');
        this.engine.noteOn(this.trackIndex, midi);
      });
      const release = () => {
        if (!this.heldMidi.has(midi)) return;
        this.heldMidi.delete(midi);
        key.classList.remove('active');
        this.engine.noteOff(this.trackIndex, midi);
      };
      key.addEventListener('pointerup', release);
      key.addEventListener('pointerleave', release);
      key.addEventListener('pointercancel', release);

      this.keyEls.set(midi, key);
      this.kbdEl.appendChild(key);
    }
    this.body.appendChild(this.kbdEl);

    const hint = document.createElement('div');
    hint.className = 'keys-hint mono';
    hint.textContent = 'KEYS Z S X D C V G B H N J M… · OCT − / =';
    this.body.appendChild(hint);

    this.syncOctave();
    this.syncTrack();
  }

  // MIDI note of the C at the current octave (C4 = 60).
  private octaveBaseMidi(): number {
    return (this.octave + 1) * 12;
  }

  private shiftOctave(delta: number) {
    const next = Math.max(MIN_OCTAVE, Math.min(MAX_OCTAVE, this.octave + delta));
    if (next === this.octave) return;
    this.releaseAllHeld();
    this.octave = next;
    this.render(); // re-map visual keys to the new octave window
  }

  private syncOctave() {
    this.octaveEl.textContent = String(this.octave);
  }

  private syncTrack() {
    const track = this.engine.tracks[this.trackIndex];
    if (!track || !this.trackNameEl?.isConnected) return;
    this.trackNameEl.textContent = `${this.trackIndex + 1}. ${TRACK_NAMES[this.trackIndex] ?? track.name}`;
  }

  private isTypingTarget(el: EventTarget | null): boolean {
    if (!(el instanceof HTMLElement)) return false;
    return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
  }

  // --- Computer keyboard ---

  private bindComputerKeyboard() {
    document.addEventListener('keydown', (e) => {
      if (e.repeat || this.isTypingTarget(e.target)) return;
      const k = e.key.toLowerCase();

      if (k === '-') { e.preventDefault(); this.shiftOctave(-1); return; }
      if (k === '=') { e.preventDefault(); this.shiftOctave(1); return; }

      const semis = KEY_SEMITONES[k];
      if (semis === undefined || this.heldKeys.has(k)) return;
      e.preventDefault();
      this.heldKeys.add(k);
      const midi = Math.min(127, this.octaveBaseMidi() + semis);
      this.keyEls.get(midi)?.classList.add('active');
      this.engine.noteOn(this.trackIndex, midi);
    });

    document.addEventListener('keyup', (e) => {
      const k = e.key.toLowerCase();
      if (!this.heldKeys.has(k)) return;
      this.heldKeys.delete(k);
      const midi = Math.min(127, this.octaveBaseMidi() + KEY_SEMITONES[k]);
      this.keyEls.get(midi)?.classList.remove('active');
      this.engine.noteOff(this.trackIndex, midi);
    });

    // Safety: drop everything when the window loses focus.
    window.addEventListener('blur', () => {
      this.heldKeys.clear();
      this.releaseAllHeld();
    });
  }

  private releaseAllHeld() {
    this.heldMidi.forEach((midi) => {
      this.engine.noteOff(this.trackIndex, midi);
      this.keyEls.get(midi)?.classList.remove('active');
    });
    this.heldMidi.clear();
    this.keyEls.forEach((el) => el.classList.remove('active'));
  }

  // --- Web MIDI (optional capability; silently stays "no device" without it) ---

  private async initMidi() {
    const nav = navigator as Navigator;
    if (!nav.requestMIDIAccess) {
      this.midiStatusEl.textContent = 'MIDI n/a';
      return;
    }
    try {
      const access: MidiAccessLike = await nav.requestMIDIAccess({ sysex: false });
      const bind = () => {
        let names: string[] = [];
        access.inputs.forEach((input) => {
          input.onmidimessage = (e: MIDIMessageEvent) => this.onMidiMessage(e);
          if (input.name) names.push(input.name);
        });
        this.midiStatusEl.textContent = names.length ? `MIDI ${names[0].slice(0, 10)}` : 'MIDI none';
      };
      access.onstatechange = bind;
      bind();
    } catch {
      this.midiStatusEl.textContent = 'MIDI denied';
    }
  }

  private onMidiMessage(e: MIDIMessageEvent) {
    const data = e.data;
    if (!data || data.length < 2) return;
    const [status, note, velocity] = Array.from(data);
    const command = status & 0xf0;
    const clamped = Math.max(0, Math.min(127, note ?? 0));
    if (command === 0x90 && (velocity ?? 0) > 0) {
      this.engine.noteOn(this.trackIndex, clamped, (velocity ?? 127) / 127);
      this.flashKey(clamped, true);
    } else if (command === 0x80 || (command === 0x90 && (velocity ?? 0) === 0)) {
      this.engine.noteOff(this.trackIndex, clamped);
      this.flashKey(clamped, false);
    }
  }

  private flashKey(midi: number, on: boolean) {
    const el = this.keyEls.get(midi);
    if (el) el.classList.toggle('active', on);
  }
}
