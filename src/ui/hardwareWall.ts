// HardwareWall: the canvas "studio room" that the hardware modules live in.
//
// Design goals (learned from the legacy board):
//   - Use native scrolling (overflow: auto) on a fixed-size wall instead of a
//     custom pan offset, so panning is smooth and never lags.
//   - Zoom = a single transform: scale() on the world, with the cursor point
//     kept anchored under the mouse.
//   - Modules are absolutely-positioned hardware units, draggable by header,
//     layout persisted to localStorage.
//
// Module dock: every registered module appears in the slide-out MODULES
// sidebar. Drag a chip from the sidebar onto the wall to place its module;
// drag an on-wall chip to relocate without hunting for the unit; click a
// chip to reveal (and auto-pan to) its module. The ⏏ button in a header
// puts the module away into the dock; double-clicking a header collapses
// its body. Docked/collapsed state persists with the layout.
//
// Performance notes:
//   - Wheel zoom events are COALESCED into a single per-frame update
//     (requestAnimationFrame). The handler itself does no layout work; all
//     reads/writes happen once per frame in flushZoom().
//   - The viewport's screen rect is cached and only refreshed on resize
//     (the wall is inset:0 inside a position:fixed #app, so it does not move
//     on scroll or zoom).

import { WALL_KEY, clamp } from './theme.js';

export interface WallModule {
  el: HTMLElement;
  header: HTMLElement;
  body: HTMLElement;
}

interface ZoomEvent {
  factor: number;
  x: number;
  y: number;
}

interface SavedLayout {
  positions: Record<string, { x: number; y: number }>;
  docked?: string[];
  collapsed?: string[];
}

interface ChipDrag {
  id: string;
  startX: number;
  startY: number;
  active: boolean;
  ghost: HTMLElement | null;
}

export class HardwareWall {
  readonly viewport: HTMLElement;
  readonly world: HTMLElement;

  private readonly WALL_W = 3400;
  private readonly WALL_H = 2800;
  private readonly MIN_ZOOM = 0.4;
  // 2.0 keeps the scaled world (3400 * 2 = 6800px) under the common
  // 8192px GPU texture limit; higher values cause re-rasterization jank.
  private readonly MAX_ZOOM = 2.0;

  private modules = new Map<string, WallModule>();
  private titles = new Map<string, string>();
  private positions: Record<string, { x: number; y: number }> = {};
  private defaults: Record<string, { x: number; y: number }> = {};
  private dockedIds = new Set<string>();
  private collapsedIds = new Set<string>();
  private chips = new Map<string, HTMLElement>();
  private zoom = 1;

  private hudZoom: HTMLElement | null = null;

  // Sidebar (module dock)
  private dockEl: HTMLElement | null = null;
  private dockListEl: HTMLElement | null = null;

  // Cached viewport rect (screen position). Refreshed on resize only.
  private viewportRect = { left: 0, top: 0, width: 0, height: 0 };

  // Coalesced zoom queue: wheel events accumulate here and are flushed once
  // per animation frame, so several events in one frame cost one layout pass.
  private zoomQueue: ZoomEvent[] = [];
  private frameScheduled = false;
  private _smoothTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(container: HTMLElement) {
    this.viewport = document.createElement('div');
    this.viewport.className = 'hw-wall';
    this.world = document.createElement('div');
    this.world.className = 'hw-world';
    this.world.style.width = `${this.WALL_W}px`;
    this.world.style.height = `${this.WALL_H}px`;
    this.viewport.appendChild(this.world);
    container.appendChild(this.viewport);

    this.refreshViewportRect();
    this.loadLayout();
    this.bindViewport();
    this.bindResize();
    this.buildHud();
    this.buildDock();
    this.applyZoom();
    // CSS may not be settled the very first frame; the wall sits below the
    // top bar, so re-measure once layout is stable.
    requestAnimationFrame(() => this.refreshViewportRect());
  }

  // --- Layout persistence ---------------------------------------------------

  private loadLayout() {
    try {
      const raw = localStorage.getItem(WALL_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as SavedLayout | Record<string, { x: number; y: number }>;
      if (parsed && typeof parsed === 'object' && 'positions' in parsed) {
        const saved = parsed as SavedLayout;
        this.positions = saved.positions || {};
        (saved.docked || []).forEach((id) => this.dockedIds.add(id));
        (saved.collapsed || []).forEach((id) => this.collapsedIds.add(id));
      } else {
        // Legacy format: the whole object was the positions map.
        this.positions = parsed as Record<string, { x: number; y: number }>;
      }
    } catch {
      this.positions = {};
    }
  }

  private saveLayout() {
    const layout: SavedLayout = {
      positions: this.positions,
      docked: [...this.dockedIds],
      collapsed: [...this.collapsedIds],
    };
    try {
      localStorage.setItem(WALL_KEY, JSON.stringify(layout));
    } catch { /* storage full — non fatal */ }
  }

  // --- Module creation -----------------------------------------------------

  addModule(id: string, title: string, defX: number, defY: number): WallModule {
    const el = document.createElement('section');
    el.className = 'hw-module';
    el.dataset.module = id;

    this.defaults[id] = { x: defX, y: defY };
    const pos = this.positions[id] || this.defaults[id];
    this.positions[id] = pos;
    el.style.left = `${pos.x}px`;
    el.style.top = `${pos.y}px`;

    const header = document.createElement('header');
    header.className = 'hw-header';
    header.innerHTML = `<span class="hw-title">${title}</span><span class="hw-screw hw-screw-l"></span><span class="hw-screw hw-screw-r"></span>`;

    // Put-away button: sends the module back into the dock.
    const dockAway = document.createElement('button');
    dockAway.type = 'button';
    dockAway.className = 'hw-dock-away';
    dockAway.textContent = '⏏';
    dockAway.title = `Put ${title} away into the MODULES dock`;
    dockAway.addEventListener('click', (e) => {
      e.stopPropagation();
      this.dockModule(id);
    });
    header.appendChild(dockAway);

    const body = document.createElement('div');
    body.className = 'hw-body';

    el.append(header, body);
    if (this.collapsedIds.has(id)) el.classList.add('collapsed');

    // Double-click on the header collapses/expands the module body.
    header.addEventListener('dblclick', (e) => {
      if (e.target instanceof HTMLElement && e.target.closest('button, input, select')) return;
      const collapsed = el.classList.toggle('collapsed');
      if (collapsed) this.collapsedIds.add(id);
      else this.collapsedIds.delete(id);
      this.saveLayout();
    });

    this.world.appendChild(el);

    this.bindModuleDrag(header, el, id);
    const mod: WallModule = { el, header, body };
    this.modules.set(id, mod);
    this.titles.set(id, title);

    // A module restored from a previous session may be docked.
    if (this.dockedIds.has(id)) el.style.display = 'none';
    this.registerChip(id, title);

    return mod;
  }

  getModule(id: string): WallModule | undefined {
    return this.modules.get(id);
  }

  isDocked(id: string): boolean {
    return this.dockedIds.has(id);
  }

  // --- Module dock (sidebar) -------------------------------------------------

  private buildDock() {
    const dock = document.createElement('aside');
    dock.className = 'hw-dock';

    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'hw-dock-tab mono';
    tab.textContent = 'MODULES';
    tab.title = 'Open the module dock';
    tab.addEventListener('click', () => this.toggleSidebar());

    const panel = document.createElement('div');
    panel.className = 'hw-dock-panel';

    const caption = document.createElement('div');
    caption.className = 'hw-dock-caption';
    caption.textContent = 'MODULE RACK';

    this.dockListEl = document.createElement('div');
    this.dockListEl.className = 'hw-dock-list';

    const hint = document.createElement('div');
    hint.className = 'hw-dock-hint mono';
    hint.textContent = 'DRAG ONTO THE WALL · CLICK TO LOCATE';

    panel.append(caption, this.dockListEl, hint);
    dock.append(panel, tab);
    this.viewport.appendChild(dock);
    this.dockEl = dock;
  }

  toggleSidebar() {
    this.dockEl?.classList.toggle('open');
  }

  private registerChip(id: string, title: string) {
    if (!this.dockListEl) return;
    const chip = document.createElement('div');
    chip.className = 'hw-dock-item';
    if (this.dockedIds.has(id)) chip.classList.add('docked');

    const led = document.createElement('span');
    led.className = 'hw-led hw-led-channel';

    const name = document.createElement('span');
    name.className = 'hw-dock-name mono';
    name.textContent = title;

    chip.append(led, name);
    chip.title = `${title} — drag onto the wall or click to locate`;
    this.chips.set(id, chip);
    this.dockListEl.appendChild(chip);

    this.bindChipDrag(chip, id);
  }

  private syncChip(id: string) {
    const chip = this.chips.get(id);
    if (!chip) return;
    chip.classList.toggle('docked', this.dockedIds.has(id));
  }

  // Put a module away: hidden from the wall, still listed in the dock.
  dockModule(id: string) {
    const mod = this.modules.get(id);
    if (!mod || this.dockedIds.has(id)) return;
    this.dockedIds.add(id);
    mod.el.style.display = 'none';
    mod.el.classList.remove('dragging');
    this.syncChip(id);
    this.saveLayout();
  }

  // Bring a module back. Without coordinates it returns to its default spot.
  restoreModule(id: string, worldX?: number, worldY?: number) {
    const mod = this.modules.get(id);
    if (!mod || !this.dockedIds.has(id)) return;
    this.dockedIds.delete(id);
    mod.el.style.display = '';
    if (worldX !== undefined && worldY !== undefined) this.setModulePos(id, worldX, worldY);
    else {
      const def = this.defaults[id];
      if (def) this.setModulePos(id, def.x, def.y);
    }
    this.syncChip(id);
    this.saveLayout();
  }

  private setModulePos(id: string, worldX: number, worldY: number) {
    const mod = this.modules.get(id);
    if (!mod) return;
    const x = Math.round(clamp(worldX, 0, this.WALL_W - 120));
    const y = Math.round(clamp(worldY, 0, this.WALL_H - 80));
    mod.el.style.left = `${x}px`;
    mod.el.style.top = `${y}px`;
    const p = this.positions[id];
    if (p) {
      p.x = x;
      p.y = y;
    }
  }

  // Pan the viewport so the module is centered, then pulse its outline.
  revealModule(id: string) {
    const mod = this.modules.get(id);
    if (!mod || this.dockedIds.has(id)) return;
    const x = parseInt(mod.el.style.left, 10);
    const y = parseInt(mod.el.style.top, 10);
    this.viewport.scrollTo({
      left: Math.max(0, x * this.zoom - this.viewport.clientWidth / 2),
      top: Math.max(0, y * this.zoom - this.viewport.clientHeight / 2),
      behavior: 'smooth',
    });
    mod.el.classList.remove('reveal');
    void mod.el.offsetWidth; // restart the animation
    mod.el.classList.add('reveal');
    setTimeout(() => mod.el.classList.remove('reveal'), 1300);
  }

  // Convert client coordinates to world coordinates (zoom + scroll aware).
  private clientToWorld(clientX: number, clientY: number): { x: number; y: number } {
    return {
      x: (clientX - this.viewportRect.left + this.viewport.scrollLeft) / this.zoom,
      y: (clientY - this.viewportRect.top + this.viewport.scrollTop) / this.zoom,
    };
  }

  private isOverViewport(clientX: number, clientY: number): boolean {
    const r = this.viewportRect;
    return clientX >= r.left && clientX <= r.left + r.width
      && clientY >= r.top && clientY <= r.top + r.height;
  }

  // Drag semantics for dock chips:
  //   press + move  -> ghost follows the cursor; release over the wall drops
  //                    the module there (restoring it if it was docked)
  //   plain click   -> locate: pan to the module (pulls it out of the dock
  //                    at its default position when necessary)
  private bindChipDrag(chip: HTMLElement, id: string) {
    const drag: ChipDrag = { id, startX: 0, startY: 0, active: false, ghost: null };

    chip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      chip.setPointerCapture(e.pointerId);
      drag.startX = e.clientX;
      drag.startY = e.clientY;
      drag.active = false;
    });

    chip.addEventListener('pointermove', (e) => {
      if (!chip.hasPointerCapture(e.pointerId)) return;
      if (!drag.active) {
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 6) return;
        drag.active = true;
        this.refreshViewportRect();
        const ghost = document.createElement('div');
        ghost.className = 'hw-dock-ghost mono';
        ghost.textContent = this.titles.get(id) ?? id;
        document.body.appendChild(ghost);
        drag.ghost = ghost;
        chip.classList.add('lifted');
      }
      if (drag.ghost) {
        drag.ghost.style.left = `${e.clientX + 10}px`;
        drag.ghost.style.top = `${e.clientY + 8}px`;
        const over = this.isOverViewport(e.clientX, e.clientY);
        drag.ghost.classList.toggle('over-wall', over);
      }
    });

    const finish = (e: PointerEvent, commit: boolean) => {
      const wasActive = drag.active;
      drag.active = false;
      chip.classList.remove('lifted');
      drag.ghost?.remove();
      drag.ghost = null;
      if (!wasActive) return;

      if (commit && this.isOverViewport(e.clientX, e.clientY)) {
        const world = this.clientToWorld(e.clientX, e.clientY);
        if (this.dockedIds.has(id)) this.restoreModule(id, world.x - 40, world.y - 14);
        else this.setModulePos(id, world.x - 40, world.y - 14);
        this.revealModule(id);
      }
    };

    chip.addEventListener('pointerup', (e) => {
      const wasActive = drag.active;
      finish(e, true);
      // Plain click (no drag) locates the module instead.
      if (!wasActive) {
        if (this.dockedIds.has(id)) this.restoreModule(id);
        this.revealModule(id);
      }
    });
    chip.addEventListener('pointercancel', (e) => finish(e, false));
  }

  // --- Viewport: native scroll + ctrl+wheel zoom ---------------------------

  private bindViewport() {
    this.viewport.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return; // let native scroll do its thing
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      this.enqueueZoom(factor, e.clientX, e.clientY);
    }, { passive: false });
  }

  private bindResize() {
    window.addEventListener('resize', () => this.refreshViewportRect());
  }

  private refreshViewportRect() {
    const r = this.viewport.getBoundingClientRect();
    this.viewportRect.left = r.left;
    this.viewportRect.top = r.top;
    this.viewportRect.width = r.width;
    this.viewportRect.height = r.height;
  }

  // Queue one zoom step; the actual work happens in the next frame.
  private enqueueZoom(factor: number, clientX: number, clientY: number) {
    this.zoomQueue.push({ factor, x: clientX, y: clientY });
    if (!this.frameScheduled) {
      this.frameScheduled = true;
      requestAnimationFrame(() => this.flushZoom());
    }
  }

  // Apply every queued zoom step in pure arithmetic (no per-event DOM access)
  // and commit zoom + scroll once. Runs at most once per frame.
  private flushZoom() {
    this.frameScheduled = false;
    const events = this.zoomQueue;
    this.zoomQueue = [];
    if (!events.length) return;

    // The viewport now sits below the top bar, so its screen rect can change
    // after construction (font/CSS settle). Re-read once per frame so the
    // anchor math is always right; this is the one layout read flushZoom does.
    this.refreshViewportRect();
    const rect = this.viewportRect;
    let z = this.zoom;
    let sl = this.viewport.scrollLeft;
    let st = this.viewport.scrollTop;

    for (const ev of events) {
      const next = clamp(z * ev.factor, this.MIN_ZOOM, this.MAX_ZOOM);
      const wx = (sl + (ev.x - rect.left)) / z;
      const wy = (st + (ev.y - rect.top)) / z;
      z = next;
      sl = wx * z - (ev.x - rect.left);
      st = wy * z - (ev.y - rect.top);
    }

    this.zoom = z;
    this.viewport.scrollLeft = sl;
    this.viewport.scrollTop = st;
    this.applyZoom();
    this.syncHud();
  }

  setZoom(z: number) {
    // Smooth ease-out for discrete HUD button clicks (not wheel drags).
    this.world.classList.add('smooth');
    if (this._smoothTimer != null) clearTimeout(this._smoothTimer);
    this._smoothTimer = window.setTimeout(() => {
      this._smoothTimer = null;
      this.world.classList.remove('smooth');
    }, 180);
    this.enqueueZoom(
      clamp(z, this.MIN_ZOOM, this.MAX_ZOOM) / this.zoom,
      this.viewportRect.left + this.viewportRect.width / 2,
      this.viewportRect.top + this.viewportRect.height / 2
    );
  }

  recenter() {
    this.viewport.scrollLeft = 80;
    this.viewport.scrollTop = 60;
  }

  resetLayout() {
    this.positions = { ...this.defaults };
    for (const [id, mod] of this.modules) {
      if (this.dockedIds.has(id)) continue; // docked units stay put away
      const pos = this.defaults[id];
      if (pos) {
        mod.el.style.left = `${pos.x}px`;
        mod.el.style.top = `${pos.y}px`;
      }
    }
    this.saveLayout();
    this.recenter();
  }

  private applyZoom() {
    this.world.style.transform = `scale(${this.zoom})`;
    this.world.style.transformOrigin = '0 0';
  }

  // --- Module drag (by header) ---------------------------------------------

  private bindModuleDrag(header: HTMLElement, el: HTMLElement, id: string) {
    let dragging = false;
    let startX = 0, startY = 0, startLeft = 0, startTop = 0;

    header.addEventListener('pointerdown', (e) => {
      if (e.target instanceof HTMLElement && e.target.closest('button, input, select')) return;
      e.preventDefault();
      header.setPointerCapture(e.pointerId);
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      startLeft = parseInt(el.style.left, 10);
      startTop = parseInt(el.style.top, 10);
      el.classList.add('dragging');
    });

    header.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = (e.clientX - startX) / this.zoom;
      const dy = (e.clientY - startY) / this.zoom;
      el.style.left = `${Math.round(startLeft + dx)}px`;
      el.style.top = `${Math.round(startTop + dy)}px`;
    });

    const end = () => {
      if (!dragging) return;
      dragging = false;
      el.classList.remove('dragging');
      const p = this.positions[id];
      p.x = parseInt(el.style.left, 10);
      p.y = parseInt(el.style.top, 10);
      this.saveLayout();
    };
    header.addEventListener('pointerup', end);
    header.addEventListener('pointercancel', end);
  }

  // --- HUD (zoom readout / buttons) ----------------------------------------

  private buildHud() {
    const hud = document.createElement('div');
    hud.className = 'hw-hud';

    const out = document.createElement('button');
    out.className = 'hw-hud-btn';
    out.textContent = '−';
    out.addEventListener('click', () => this.setZoom(this.zoom - 0.2));

    const label = document.createElement('span');
    label.className = 'hw-hud-label mono';
    this.hudZoom = label;

    const zin = document.createElement('button');
    zin.className = 'hw-hud-btn';
    zin.textContent = '+';
    zin.addEventListener('click', () => this.setZoom(this.zoom + 0.2));

    const home = document.createElement('button');
    home.className = 'hw-hud-btn';
    home.textContent = '⌂';
    home.title = 'Recenter';
    home.addEventListener('click', () => this.recenter());

    const reset = document.createElement('button');
    reset.className = 'hw-hud-btn';
    reset.textContent = 'RESET';
    reset.title = 'Reset wall layout to defaults';
    reset.addEventListener('click', () => this.resetLayout());

    const dockBtn = document.createElement('button');
    dockBtn.className = 'hw-hud-btn';
    dockBtn.textContent = '▤';
    dockBtn.title = 'Toggle the MODULES dock';
    dockBtn.addEventListener('click', () => this.toggleSidebar());

    hud.append(out, label, zin, home, dockBtn, reset);
    this.viewport.appendChild(hud);
    this.syncHud();
  }

  private syncHud() {
    if (this.hudZoom) this.hudZoom.textContent = `${Math.round(this.zoom * 100)}%`;
  }
}
