import { describe, expect, it } from 'vitest';
import { captureHiding, onScreen } from '../src/shared/notesPrivacy';

describe('keeping the notes window out of screen sharing', () => {
  it('promises it only on Windows versions that leave the window out', () => {
    expect(captureHiding('win32', '10.0.22631')).toBe('hidden');
    expect(captureHiding('win32', '10.0.19041')).toBe('hidden');
    expect(captureHiding('win32', '10.0.18363')).toBe('black');
    expect(captureHiding('win32', 'odd')).toBe('black');
    expect(captureHiding('darwin', '23.6.0')).toBe('visible');
    expect(captureHiding('darwin', '25.1.0')).toBe('visible');
    expect(captureHiding('linux', '6.8.0-40-generic')).toBe('visible');
  });

  it('knows when a remembered position is off every screen', () => {
    const screens = [{ x: 0, y: 0, width: 1920, height: 1040 }, { x: 1920, y: 0, width: 1280, height: 1024 }];
    expect(onScreen({ x: 100, y: 100, width: 720, height: 480 }, screens)).toBe(true);
    expect(onScreen({ x: 2000, y: 100, width: 720, height: 480 }, screens)).toBe(true);
    expect(onScreen({ x: 4000, y: 100, width: 720, height: 480 }, screens)).toBe(false);
    expect(onScreen({ x: 100, y: 1030, width: 720, height: 480 }, screens)).toBe(false);
    expect(onScreen({ x: -700, y: 100, width: 720, height: 480 }, screens)).toBe(false);
  });
});
