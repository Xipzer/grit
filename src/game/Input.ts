import { codeFor } from './keybinds';

/**
 * Player input: pointer-lock mouse look on desktop, plus a lock-free mode
 * for iOS/iPadOS Safari, which has no Pointer Lock API. In lock-free mode
 * the keyboard is always active, dragging the canvas looks around, the
 * secondary click aims/places and the wheel steps the hotbar.
 *
 * Touch controls (TouchControls) feed the same state: the virtual stick
 * merges with WASD, and action buttons press the same keys and edges.
 * Movement keys come from the rebindable map in keybinds.ts.
 */
export class Input {
  keys = new Set<string>();
  yaw = 0;
  pitch = 0;
  locked = false;

  /** The browser has no Pointer Lock (iOS/iPadOS): run without it. */
  readonly lockFree: boolean;

  /** Virtual touch stick, -1..1; merged with WASD by the move helpers. */
  stickX = 0;
  stickY = 0;
  /** Controller left stick (after its deadzone), -1..1; merged the same way. */
  padX = 0;
  padY = 0;
  /** Controller triggers 0..1, read by the aircraft collective (lift). */
  padLT = 0;
  padRT = 0;

  /** Left mouse held (harvest / primary action: fire, draw, swing). */
  harvestHeld = false;
  /** Left mouse pressed this frame (edge), consumed by the game. */
  private triggerEdge = false;
  /** Left mouse released this frame (edge), consumed by the game. */
  private releaseEdge = false;
  /** Right mouse held: ADS when a gun is selected. */
  aimHeld = false;
  /** Edge-triggered right click, consumed by the game each frame. */
  private placeQueued = false;
  /** R key pressed (reload), consumed by the game each frame. */
  private reloadQueued = false;
  /** Hotbar wheel scroll, consumed by the game each frame. */
  private wheel = 0;

  /** Controller play without pointer lock (see engage()). */
  private padEngaged = false;

  /** Called on pointer-lock changes; the Game decides what to show. */
  onLockChange: ((locked: boolean) => void) | null = null;

  /** A text field owns the keyboard (chat): keys are not collected. */
  textMode = false;

  /** Physical keys held, kept apart from virtual touch keys so releasing
   *  one never cancels the other. */
  private physical = new Set<string>();
  private virtual = new Set<string>();
  /** Pointer id of a lock-free mouse drag that is looking around. */
  private lookPointer: number | null = null;
  private lookLastX = 0;
  private lookLastY = 0;

  private canvas: HTMLElement;
  private sensitivity = 0.0022;

  /**
   * Request pointer lock. Resolves false when the browser rejects it
   * (Chrome refuses for ~1.25 s after an Escape release) — the caller
   * keeps the overlay up and the next click retries. On iOS/iPadOS there
   * is no Pointer Lock at all: the first tap just starts the session.
   */
  lock(): Promise<boolean> {
    if (this.lockFree) {
      // No lock to take: the tap just dismisses the resume overlay.
      this.locked = true;
      this.onLockChange?.(true);
      return Promise.resolve(true);
    }
    try {
      const p = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (p && typeof p.catch === 'function') return p.then(() => true).catch(() => false);
      return Promise.resolve(true);
    } catch {
      return Promise.resolve(false);
    }
  }

  constructor(canvas: HTMLElement) {
    this.canvas = canvas;
    this.lockFree = typeof (canvas as HTMLElement).requestPointerLock !== 'function';
    // Lock-free sessions are always live: keyboard and touch need no lock.
    if (this.lockFree) this.locked = true;

    this.canvas.addEventListener('click', () => {
      // A click while the controller drives hands over to the mouse.
      if (!this.locked || (this.padEngaged && !this.lockFree && !document.pointerLockElement)) void this.lock();
    });

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (this.locked) this.padEngaged = false;
      this.onLockChange?.(this.locked);
      if (!this.locked) {
        this.keys.clear();
        this.physical.clear();
        this.harvestHeld = false;
        this.aimHeld = false;
      }
    });

    document.addEventListener('mousemove', (e) => {
      // Relative movement exists only under real pointer lock (a simulated
      // lock in tests counts); the lock-free mode looks while dragging.
      if (!this.locked || this.lockFree) return;
      // Controller play without the lock: a resting mouse must not steer.
      if (this.padEngaged && !document.pointerLockElement) return;
      this.lookBy(e.movementX, e.movementY);
    });

    window.addEventListener('keydown', (e) => {
      if (this.textMode) return;
      if (!this.locked && !this.lockFree) return;
      this.physical.add(e.code);
      this.keys.add(e.code);
      if (e.code === 'Space' || e.code === 'Tab') e.preventDefault();
      if (e.code === 'KeyR' && !e.repeat) this.reloadQueued = true;
    });
    window.addEventListener('keyup', (e) => {
      this.physical.delete(e.code);
      if (!this.virtual.has(e.code)) this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.physical.clear();
      this.virtual.clear();
      this.stickX = this.stickY = 0;
      this.harvestHeld = false;
      this.aimHeld = false;
    });

    this.canvas.addEventListener('mousedown', (e) => {
      if (!this.locked) return;
      if (this.padEngaged && !this.lockFree && !document.pointerLockElement) return; // the click takes the lock
      if (e.button === 0) {
        this.harvestHeld = true;
        this.triggerEdge = true;
      }
      if (e.button === 2) {
        this.placeQueued = true;
        this.aimHeld = true;
      }
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) {
        this.harvestHeld = false;
        this.releaseEdge = true;
      }
      if (e.button === 2) this.aimHeld = false;
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    // Safari's own pinch gesture: touch-action: none covers it, this is
    // the belt-and-braces for older WebKit.
    document.addEventListener('gesturestart', (e) => e.preventDefault());
    this.canvas.addEventListener('wheel', (e) => {
      if (!this.locked) return;
      this.wheel += e.deltaY > 0 ? 1 : -1;
    });

    // Lock-free mouse look: hold a button and drag (a Magic Trackpad or
    // mouse has no relative movement without Pointer Lock). Touch drags
    // are handled by TouchControls.
    this.canvas.addEventListener('pointerdown', (e) => {
      if (!this.lockFree || e.pointerType === 'touch') return;
      if (e.button !== 0 && e.button !== 2) return;
      this.lookPointer = e.pointerId;
      this.lookLastX = e.clientX;
      this.lookLastY = e.clientY;
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.lookPointer) return;
      this.lookBy(e.clientX - this.lookLastX, e.clientY - this.lookLastY);
      this.lookLastX = e.clientX;
      this.lookLastY = e.clientY;
    });
    const endLook = (e: PointerEvent): void => {
      if (e.pointerId === this.lookPointer) this.lookPointer = null;
    };
    this.canvas.addEventListener('pointerup', endLook);
    this.canvas.addEventListener('pointercancel', endLook);
  }

  /** Turn the view by a pixel delta (mouse drag, touch drag). */
  lookBy(dx: number, dy: number, sensitivity = this.sensitivity): void {
    this.yaw -= dx * sensitivity;
    this.pitch -= dy * sensitivity;
    const lim = Math.PI / 2 - 0.01;
    this.pitch = Math.max(-lim, Math.min(lim, this.pitch));
  }

  /** Forward axis -1..1: WASD plus the touch stick. */
  moveForward(): number {
    const f = codeFor('forward');
    const b = codeFor('back');
    const key = (this.keys.has(f) ? 1 : 0) - (this.keys.has(b) ? 1 : 0);
    return Math.max(-1, Math.min(1, key + this.stickY + this.padY));
  }

  /** Strafe axis -1..1: WASD plus the touch stick. */
  moveStrafe(): number {
    const r = codeFor('right');
    const l = codeFor('left');
    const key = (this.keys.has(r) ? 1 : 0) - (this.keys.has(l) ? 1 : 0);
    return Math.max(-1, Math.min(1, key + this.stickX + this.padX));
  }

  /** Step the hotbar as a wheel notch would (controller bumpers). */
  addWheel(n: number): void {
    this.wheel += n;
  }

  /**
   * Start playing from a controller. A gamepad press is not a user gesture
   * for Pointer Lock, so controller play runs like the lock-free mode:
   * input is live without the lock, and the mouse can take over later.
   */
  engage(): void {
    if (this.locked) return;
    this.locked = true;
    this.padEngaged = true;
    this.onLockChange?.(true);
  }

  /** True while a controller drives play without pointer lock. */
  get controllerEngaged(): boolean {
    return this.padEngaged;
  }

  /** Stop playing (controller pause): release a real lock if there is one. */
  disengage(): void {
    if (!this.locked) return;
    if (document.pointerLockElement === this.canvas) {
      document.exitPointerLock();
      return; // pointerlockchange finishes the job
    }
    this.locked = false;
    this.padEngaged = false;
    this.keys.clear();
    this.physical.clear();
    this.harvestHeld = false;
    this.aimHeld = false;
    this.onLockChange?.(false);
  }

  /** Aircraft collective -1..1: jump key or right trigger climbs; Ctrl, C
   *  or the left trigger sinks. */
  lift(): number {
    const up = this.keys.has(codeFor('jump')) ? 1 : 0;
    const down = this.keys.has('ControlLeft') || this.keys.has('ControlRight') || this.keys.has('KeyC') ? 1 : 0;
    return Math.max(-1, Math.min(1, up - down + this.padRT - this.padLT));
  }

  /** Drop every held key (chat opened, focus lost). */
  clearKeys(): void {
    this.keys.clear();
    this.physical.clear();
  }

  /** Press/release a key from a touch button without dropping a physical
   *  key held at the same time. */
  setVirtual(code: string, down: boolean): void {
    if (down) {
      this.virtual.add(code);
      this.keys.add(code);
    } else {
      this.virtual.delete(code);
      if (!this.physical.has(code)) this.keys.delete(code);
    }
  }

  /** Queue a primary-action press/release from a touch button. */
  touchPrimary(down: boolean): void {
    this.harvestHeld = down;
    if (down) this.triggerEdge = true;
    else this.releaseEdge = true;
  }

  /** Queue a secondary action (place / aim) from a touch button. */
  touchSecondary(down: boolean): void {
    this.aimHeld = down;
    if (down) this.placeQueued = true;
  }

  /** Changing hand ownership consumes both held buttons and buffered edges.
   * Walking, looking and hotbar selection remain available. */
  discardHandActions(): void {
    this.harvestHeld = this.aimHeld = false;
    this.triggerEdge = this.releaseEdge = this.placeQueued = this.reloadQueued = false;
  }

  consumePlace(): boolean {
    const v = this.placeQueued;
    this.placeQueued = false;
    return v;
  }

  /** True once per left-mouse press (semi-auto fire, swing, draw start). */
  consumeTriggerEdge(): boolean {
    const v = this.triggerEdge;
    this.triggerEdge = false;
    return v;
  }

  /** True once per left-mouse release (bow let-down / release). */
  consumeReleaseEdge(): boolean {
    const v = this.releaseEdge;
    this.releaseEdge = false;
    return v;
  }

  /** True once per R press (reload). */
  consumeReload(): boolean {
    const v = this.reloadQueued;
    this.reloadQueued = false;
    return v;
  }

  consumeWheel(): number {
    const v = this.wheel;
    this.wheel = 0;
    return v;
  }

  /** Unit view direction from yaw/pitch. */
  viewDirection(out: { x: number; y: number; z: number }): void {
    const cp = Math.cos(this.pitch);
    out.x = -Math.sin(this.yaw) * cp;
    out.y = Math.sin(this.pitch);
    out.z = -Math.cos(this.yaw) * cp;
  }
}
