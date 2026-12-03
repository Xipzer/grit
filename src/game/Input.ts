/**
 * Pointer-lock mouse look + keyboard + mouse button state.
 * The overlay element is shown/hidden by the Game based on `locked`.
 */
export class Input {
  keys = new Set<string>();
  yaw = 0;
  pitch = 0;
  locked = false;

  /** Edge-triggered mouse buttons, consumed by the game each frame. */
  private breakQueued = false;
  private placeQueued = false;

  private canvas: HTMLElement;
  private overlay: HTMLElement;
  private sensitivity = 0.0022;

  constructor(canvas: HTMLElement, overlay: HTMLElement) {
    this.canvas = canvas;
    this.overlay = overlay;

    this.canvas.addEventListener('click', () => {
      if (!this.locked) this.canvas.requestPointerLock();
    });

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      this.overlay.classList.toggle('hidden', this.locked);
      if (!this.locked) this.keys.clear();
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
      if (e.code === 'Space') e.preventDefault();
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => this.keys.clear());

    this.canvas.addEventListener('mousedown', (e) => {
      if (!this.locked) return;
      if (e.button === 0) this.breakQueued = true;
      if (e.button === 2) this.placeQueued = true;
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  consumeBreak(): boolean {
    const v = this.breakQueued;
    this.breakQueued = false;
    return v;
  }

  consumePlace(): boolean {
    const v = this.placeQueued;
    this.placeQueued = false;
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
