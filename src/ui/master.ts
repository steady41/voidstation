// Master Section module: master volume, brickwall limiter (toggle + threshold)
// and a real output meter fed by the engine's AnalyserNode tap (post-limiter).
// The meter runs on requestAnimationFrame but only while the transport plays,
// and falls back to an idle state otherwise.

import type { AudioEngine } from '../audio/engine.js';
import { makeBtn, makeReadout, makeTag } from './rack.js';

const SEGMENTS = 14;

export class MasterSection {
  private engine: AudioEngine;
  private body: HTMLElement;

  private volumeSlider!: HTMLInputElement;
  private volumeVal!: HTMLElement;
  private limitBtn!: HTMLButtonElement;
  private threshSlider!: HTMLInputElement;
  private threshVal!: HTMLElement;
  private segs: HTMLElement[] = [];
  private peakEl!: HTMLElement;
  private rafId: number | null = null;
  private lastLevels: number[] = new Array(SEGMENTS).fill(0);

  constructor(engine: AudioEngine, body: HTMLElement) {
    this.engine = engine;
    this.body = body;
    this.render();
    this.startMeter();
    this.engine.onStateChange(() => this.sync());
  }

  private render() {
    this.body.innerHTML = '';
    this.body.className = 'master';

    // --- Master volume ---
    const volGroup = document.createElement('div');
    volGroup.className = 'hw-group';
    volGroup.appendChild(makeTag('MASTER VOL'));
    const volRow = document.createElement('div');
    volRow.className = 'master-row';
    this.volumeSlider = document.createElement('input');
    this.volumeSlider.type = 'range';
    this.volumeSlider.min = '0';
    this.volumeSlider.max = '1';
    this.volumeSlider.step = '0.01';
    this.volumeVal = makeReadout('80%', 'master-val');
    let volGesture = false;
    this.volumeSlider.addEventListener('input', () => {
      if (!volGesture) {
        volGesture = true;
        this.engine.beginHistory();
      }
      const v = parseFloat(this.volumeSlider.value);
      this.engine.setMasterVolume(v);
      this.volumeVal.textContent = `${Math.round(v * 100)}%`;
    });
    this.volumeSlider.addEventListener('change', () => {
      if (!volGesture) return;
      volGesture = false;
      this.engine.commitHistory();
    });
    volRow.append(this.volumeSlider, this.volumeVal);
    volGroup.appendChild(volRow);
    this.body.appendChild(volGroup);

    // --- Limiter ---
    const limGroup = document.createElement('div');
    limGroup.className = 'hw-group';
    limGroup.appendChild(makeTag('LIMITER'));
    const limRow = document.createElement('div');
    limRow.className = 'master-row';

    this.limitBtn = makeBtn('OFF', 'master-limit');
    this.limitBtn.title = 'Brickwall limiter on the master bus';
    this.limitBtn.addEventListener('click', () => {
      this.engine.beginHistory();
      this.engine.setLimiterEnabled(!this.engine.limiterEnabled);
      this.engine.commitHistory();
      this.sync();
    });

    this.threshSlider = document.createElement('input');
    this.threshSlider.type = 'range';
    this.threshSlider.min = '-40';
    this.threshSlider.max = '0';
    this.threshSlider.step = '1';
    this.threshSlider.title = 'Limiter threshold (dB)';
    let thrGesture = false;
    this.threshSlider.addEventListener('input', () => {
      if (!thrGesture) {
        thrGesture = true;
        this.engine.beginHistory();
      }
      const db = parseFloat(this.threshSlider.value);
      this.engine.setLimiterThreshold(db);
      this.threshVal.textContent = `${db}dB`;
    });
    this.threshSlider.addEventListener('change', () => {
      if (!thrGesture) return;
      thrGesture = false;
      this.engine.commitHistory();
    });

    this.threshVal = makeReadout('-10dB', 'master-val');

    limRow.append(this.limitBtn, this.threshSlider, this.threshVal);
    limGroup.appendChild(limRow);
    this.body.appendChild(limGroup);

    // --- Output meter (LED strip) ---
    const meterGroup = document.createElement('div');
    meterGroup.className = 'hw-group';
    meterGroup.appendChild(makeTag('OUTPUT'));
    const strip = document.createElement('div');
    strip.className = 'master-meter';
    this.segs = [];
    for (let i = 0; i < SEGMENTS; i++) {
      const seg = document.createElement('span');
      seg.className = `master-seg${i >= SEGMENTS - 2 ? ' hot' : i >= SEGMENTS - 5 ? ' warm' : ''}`;
      strip.appendChild(seg);
      this.segs.push(seg);
    }
    meterGroup.appendChild(strip);

    const meta = document.createElement('div');
    meta.className = 'master-meta';
    this.peakEl = makeReadout('PEAK --%', 'master-peak mono');
    meta.appendChild(this.peakEl);
    meterGroup.appendChild(meta);
    this.body.appendChild(meterGroup);

    this.sync();
  }

  private sync() {
    this.volumeSlider.value = String(this.engine.masterVolume);
    this.volumeVal.textContent = `${Math.round(this.engine.masterVolume * 100)}%`;
    this.limitBtn.textContent = this.engine.limiterEnabled ? 'ON' : 'OFF';
    this.limitBtn.classList.toggle('active', this.engine.limiterEnabled);
    this.threshSlider.disabled = !this.engine.limiterEnabled;
    this.threshSlider.classList.toggle('disabled', !this.engine.limiterEnabled);
    this.threshSlider.value = String(this.engine.limiterThreshold);
    this.threshVal.textContent = `${this.engine.limiterThreshold}dB`;
  }

  // Smoothed LED meter: attack is instant, release decays over a few frames.
  private startMeter() {
    const tick = () => {
      const playing = this.engine.isPlaying && !!this.engine.masterAnalyser;
      const level = playing ? this.engine.getMasterLevel() : 0;
      const lit = level * SEGMENTS;
      for (let i = 0; i < SEGMENTS; i++) {
        const target = lit > i ? 1 : 0;
        this.lastLevels[i] += (target - this.lastLevels[i]) * (target > this.lastLevels[i] ? 0.9 : 0.18);
        const seg = this.segs[i];
        if (seg) seg.style.opacity = this.lastLevels[i] < 0.05 ? '' : String(this.lastLevels[i]);
        if (seg) seg.classList.toggle('lit', this.lastLevels[i] >= 0.05);
      }
      if (playing) {
        this.peakEl.textContent = `PEAK ${String(Math.round(level * 100)).padStart(3, ' ')}%`;
      } else {
        this.peakEl.textContent = 'PEAK --%';
      }
      this.rafId = requestAnimationFrame(tick);
    };
    if (this.rafId === null) this.rafId = requestAnimationFrame(tick);
  }
}
