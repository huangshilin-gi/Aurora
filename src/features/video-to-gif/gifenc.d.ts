declare module 'gifenc' {
  export type Palette = number[][];

  export type GifEncoder = {
    writeFrame(indexedPixels: Uint8Array, width: number, height: number, options?: {
      palette?: Palette;
      delay?: number;
      repeat?: number;
    }): void;
    finish(): void;
    bytes(): Uint8Array;
    bytesView(): Uint8Array;
  };

  export function GIFEncoder(options?: { initialCapacity?: number; auto?: boolean }): GifEncoder;
  export function quantize(pixels: Uint8Array, maxColors: number, options?: { format?: 'rgb565' | 'rgb444' | 'rgba4444' }): Palette;
  export function applyPalette(pixels: Uint8ClampedArray, palette: Palette, format?: 'rgb565' | 'rgb444' | 'rgba4444'): Uint8Array;
}
