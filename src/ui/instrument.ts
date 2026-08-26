// Synth Editor module: waveform selector + ADSR envelope for the currently
// selected mixer channel. The engine already stores synthType/adsr per track
// (and serializes both) — this panel is the editing surface for them.
// Slider drags commit a single undo entry per gesture (same pattern as FxRack).

import type { AudioEngine } from '../audio/engine.js';
import type { WaveformType, AdsrParams } from '../types.js';
import { makeBtn, makeReadout, makeTag } from './rack.js';
import { TRACK_NAMES } from './theme.js';

interface AdsrSpec {
  key: keyof AdsrParams;
  label: string;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
}

const WAVES: { value: WaveformType; label: string }[] = [
  { value: 'sine', label: 'SINE' },
  { value: 'triangle', label: 'TRI' },
  { value: 'square', label: 'SQR' },
  { value: 'sawtooth', label: 'SAW' },
  { value: 'noise', label: 'NOISE' },
];

const ADSR_SPECS: AdsrSpec[] = [
  { key: 'attack', label: 'ATT', min: 0.001, max: 2, step: 0.005, format: ms },
  { key: 'decay', label: 'DEC', min: 0.001, max: 2, step: 0.005, format: ms },
  { key: 'sustain', label: 'SUS', min: 0, max: 1, step: 0.01, format: pct },
  { key: 'release', label: 'REL', min: 0.02, max: 4, step: 0.01, format: s },
];

function ms(v: number): string {
  return v < 0.1 ? `${Math.round(v * 1000)}ms` : `${v.toFixed(2)}s`;
}
function s(v: number): string {
  return `${v.toFixed(2)}s`;
}
function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

export class Instrument {
  private engine: AudioEngine;
  private body: HTMLElement;

  private trackIndex = 0;
  private trackNameEl!: HTMLElement;
  private waveButtons = new Map<WaveformType, HTMLButtonElement>();
  private sliders = new Map<keyof AdsrParams, HTMLInputElement>();

  constructor(engine: AudioEngine, body: HTMLElement) {
    this.engine = engine;
    this.body = body;
    this.render();
    this.engine.onPatternChange(() => this.sync());
  }

  setTrack(index: number) {
    this.trackIndex = index;
    this.sync();
  }

  private render() {
    this.body.innerHTML = '';
    this.body.className = 'instr';

    const track = this.engine.tracks[this.trackIndex];
    this.trackNameEl = makeReadout('1. KICK', 'instr-track');
    this.body.appendChild(this.trackNameEl);

    // --- Waveform selector ---
    const waveGroup = document.createElement('div');
    waveGroup.className = 'hw-group';
    waveGroup.appendChild(makeTag('WAVE'));
    const waveRow = document.createElement('div');
    waveRow.className = 'instr-waves';
    WAVES.forEach(({ value, label }) => {
      const btn = makeBtn(label, 'instr-wave');
      btn.dataset.wave = value;
      btn.addEventListener('click', () => {
        if (this.engine.tracks[this.trackIndex].synthType === value) return;
        this.engine.beginHistory();
        this.engine.setSynthType(this.trackIndex, value);
        this.engine.commitHistory();
        this.sync();
      });
      this.waveButtons.set(value, btn);
      waveRow.appendChild(btn);
    });
    waveGroup.appendChild(waveRow);
    this.body.appendChild(waveGroup);

    // --- ADSR sliders ---
    const envGroup = document.createElement('div');
    envGroup.className = 'hw-group';
    envGroup.appendChild(makeTag('ENVELOPE'));
    const envRows = document.createElement('div');
    envRows.className = 'instr-env';
    ADSR_SPECS.forEach((spec) => {
      envRows.appendChild(this.buildSlider(spec));
    });
    envGroup.appendChild(envRows);
    this.body.appendChild(envGroup);

    // --- Preview ---
    const actions = document.createElement('div');
    actions.className = 'instr-actions';
    const preview = makeBtn('▶ PREVIEW NOTE');
    preview.title = 'Play one note with the current settings';
    preview.addEventListener('click', () => {
      const midi = 60; // C4 — a neutral reference pitch
      this.engine.playSynthNote(this.trackIndex, midi, null, 0.35);
    });
    actions.appendChild(preview);
    this.body.appendChild(actions);

    this.sync();
  }

  private buildSlider(spec: AdsrSpec): HTMLElement {
    const wrap = document.createElement('label');
    wrap.className = 'instr-param';

    const head = document.createElement('span');
    head.className = 'instr-param-head';

    const label = document.createElement('span');
    label.className = 'instr-param-label';
    label.textContent = spec.label;

    const readout = document.createElement('span');
    readout.className = 'instr-param-val mono';

    head.append(label, readout);

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = String(spec.min);
    slider.max = String(spec.max);
    slider.step = String(spec.step);
    const el = slider as HTMLInputElement & { _gesture?: boolean };
    slider.addEventListener('input', () => {
      if (!el._gesture) {
        el._gesture = true;
        this.engine.beginHistory();
      }
      const val = parseFloat(slider.value);
      this.engine.setAdsrParam(this.trackIndex, spec.key, val);
      readout.textContent = spec.format(val);
    });
    slider.addEventListener('change', () => {
      if (el._gesture) {
        el._gesture = false;
        this.engine.commitHistory();
      }
    });

    this.sliders.set(spec.key, slider);
    wrap.append(head, slider);
    return wrap;
  }

  private sync() {
    const track = this.engine.tracks[this.trackIndex];
    if (!track || !this.trackNameEl.isConnected) return;
    this.trackNameEl.textContent = `${this.trackIndex + 1}. ${TRACK_NAMES[this.trackIndex] ?? track.name}`;
    this.waveButtons.forEach((btn, value) => {
      btn.classList.toggle('active', track.synthType === value);
    });
    const vals: Record<keyof AdsrParams, number> = {
      attack: track.adsr.attack,
      decay: track.adsr.decay,
      sustain: track.adsr.sustain,
      release: track.adsr.release,
    };
    this.sliders.forEach((slider, key) => {
      const spec = ADSR_SPECS.find((sp) => sp.key === key)!;
      if (document.activeElement !== slider) slider.value = String(vals[key]);
      const valEl = slider.parentElement?.querySelector<HTMLElement>('.instr-param-val');
      if (valEl) valEl.textContent = spec.format(vals[key]);
    });
  }
}
