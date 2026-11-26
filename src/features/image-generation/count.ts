export const maxImageCount = 10;

export function isImageCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maxImageCount;
}
