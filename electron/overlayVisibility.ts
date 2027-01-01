/** Decides when the floating pill is visible. Independent of Electron so it can be unit-tested. */
export const OVERLAY_GRACE_MS = 2000;

export class OverlayVisibility {
  private enabled = false;
  private always = false;
  private active = 0;
  private grace = false;
  private visible = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;

  constructor(
    private readonly onChange: (visible: boolean) => void,
    private readonly graceMs = OVERLAY_GRACE_MS,
  ) {}

  setEnabled(enabled: boolean): void {
    if (!enabled) {
      this.generation += 1;
      this.active = 0;
      this.grace = false;
      this.clearTimer();
    }
    this.enabled = enabled;
    this.update();
  }

  setAlways(always: boolean): void {
    this.always = always;
    this.update();
  }

  /** Marks a real-input action; call the returned function when it ends. */
  begin(): () => void {
    if (!this.enabled) return () => undefined;
    const generation = this.generation;
    this.active += 1;
    this.clearTimer();
    this.grace = false;
    this.update();
    let ended = false;
    return () => {
      if (ended || generation !== this.generation) return;
      ended = true;
      this.active = Math.max(0, this.active - 1);
      if (this.active === 0 && this.enabled) {
        this.grace = true;
        this.clearTimer();
        this.timer = setTimeout(() => {
          this.timer = null;
          this.grace = false;
          this.update();
        }, this.graceMs);
      }
      this.update();
    };
  }

  /** Cursor restoration extends a visible pill but never opens a hidden one. */
  beginRestore(): () => void {
    return this.active > 0 || this.grace ? this.begin() : () => undefined;
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private update(): void {
    const next = this.enabled && (this.always || this.active > 0 || this.grace);
    if (next === this.visible) return;
    this.visible = next;
    this.onChange(next);
  }
}
