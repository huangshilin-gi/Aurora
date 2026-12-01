export const pointsChangedEvent = 'aurora:points-changed';

export async function fetchWithPointsUpdate(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } finally {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(pointsChangedEvent));
  }
}
