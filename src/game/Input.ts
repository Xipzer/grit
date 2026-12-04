/**
 * Pointer-lock mouse look + keyboard + mouse button state.
 * Left button is a hold (harvest); right button is edge-triggered (place).
 * The overlay element is shown/hidden by the Game based on `locked`.
 */
export class Input {
  keys = new Set<string>();
  yaw = 0;
  pitch = 0;
  locked = false;

  /** Left mouse held (harvest). */
  harvestHeld = false;
  /** Edge-triggered right click, consumed by the game each frame. */
  private placeQueued = false;
  /** Hotbar wheel scroll, consumed by the game each frame. */
  private wheel = 0;

  /** Called on pointer-lock changes; the Game decides what to show. */
  onLockChange: ((locked: boolean) => void) | null = null;

  private canvas: HTMLElement;
  private sensitivity = 0.0022;

  /**
   * Request pointer lock. Resolves false when the browser rejects it
   * (Chrome refuses for ~1.25 s after an Escape release) — the caller
   * keeps the overlay up and the next click retries.
   */
  lock(): Promise<boolean> {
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

    this.canvas.addEventListener('click', () => {
      if (!this.locked) void this.lock();
    });

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      this.onLockChange?.(this.locked);
      if (!this.locked) {
        this.keys.clear();
        this.harvestHeld = false;
      }
    });

    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.yaw -= e.movementX * this.sensitivity;
      this.pitch -= e.movementY * this.sensitivity;
      const lim = Math.PI / 2 - 0.01;
      this.pitch = Math.max(-lim, Math.min(lim, this.pitch));
    });

    window.addEventListener('keydown', (e) => {
      if (!this.locked) return;
      this.keys.add(e.code);
      if (e.code === 'Space' || e.code === 'Tab') e.preventDefault();
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.harvestHeld = false;
    });

    this.canvas.addEventListener('mousedown', (e) => {
      if (!this.locked) return;
      if (e.button === 0) this.harvestHeld = true;
      if (e.button === 2) this.placeQueued = true;
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.harvestHeld = false;
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener('wheel', (e) => {
      if (!this.locked) return;
      this.wheel += e.deltaY > 0 ? 1 : -1;
    });
  }

  consumePlace(): boolean {
    const v = this.placeQueued;
    this.placeQueued = false;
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
