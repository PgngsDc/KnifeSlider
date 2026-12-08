export type Keymap = {
  forward: string[]; back: string[]; left: string[]; right: string[];
  jump: string[]; sprint: string[]; crouch: string[];
  throw: string[]; recall: string[]; inspect: string[]; scoreboard: string[];
};

export const DEFAULT_KEYS: Keymap = {
  forward: ['KeyW', 'ArrowUp'], back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'],
  jump: ['Space'], sprint: ['ShiftLeft', 'ShiftRight'], crouch: ['ControlLeft', 'KeyC'],
  throw: ['KeyQ'], recall: ['KeyR'], inspect: ['KeyF'], scoreboard: ['Tab'],
};

export class Input {
  private down = new Set<string>();
  private pressed = new Set<string>();
  mouseDX = 0; mouseDY = 0;
  locked = false;
  fireHeld = false;
  firePressed = false;
  altPressed = false;
  sensitivity = 1;
  invertY = false;
  onLockChange?: (locked: boolean) => void;
  onEsc?: () => void;

  constructor(private el: HTMLElement, public keys: Keymap = DEFAULT_KEYS) {
    this.el.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    document.addEventListener('pointerlockchange', this.onPointerLock);
    this.el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  requestLock() { this.el.requestPointerLock?.(); }
  exitLock() { document.exitPointerLock?.(); }

  private onPointerLock = () => {
    this.locked = document.pointerLockElement === this.el;
    if (!this.locked) { this.down.clear(); this.fireHeld = false; this.onEsc?.(); }
    this.onLockChange?.(this.locked);
  };

  private onMouseDown = (e: MouseEvent) => {
    if (!this.locked) { this.requestLock(); return; }
    if (e.button === 0) { this.fireHeld = true; this.firePressed = true; }
    if (e.button === 2) this.altPressed = true;
  };
  private onMouseUp = (e: MouseEvent) => { if (e.button === 0) this.fireHeld = false; };

  private onMouseMove = (e: MouseEvent) => {
    if (!this.locked) return;
    this.mouseDX += e.movementX * 0.0022 * this.sensitivity;
    this.mouseDY += e.movementY * 0.0022 * this.sensitivity * (this.invertY ? -1 : 1);
  };

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.code === 'Tab') e.preventDefault();
    if (!this.down.has(e.code)) this.pressed.add(e.code);
    this.down.add(e.code);
  };
  private onKeyUp = (e: KeyboardEvent) => { this.down.delete(e.code); };

  held(action: keyof Keymap) { return this.keys[action].some((k) => this.down.has(k)); }
  tapped(action: keyof Keymap) { return this.keys[action].some((k) => this.pressed.has(k)); }

  /** call once per frame, after reading */
  endFrame() {
    this.pressed.clear();
    this.firePressed = false;
    this.altPressed = false;
    this.mouseDX = 0;
    this.mouseDY = 0;
  }

  dispose() {
    this.el.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    document.removeEventListener('pointerlockchange', this.onPointerLock);
  }
}
