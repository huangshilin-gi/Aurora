export const redeemedPoints = 200;
export const initialPoints = 200;

export function getImagePointsCost(model: string, count: number): number | undefined {
  if (model === 'gpt-image-2') return 20 * count;
  if (model.toLowerCase().startsWith('doubao-seedream')) return 10 * count;
  return undefined;
}

export function getVideoPointsCost(model: string): number | undefined {
  return model.trim().toLowerCase() === 'minimax-h3' ? 60 : undefined;
}
