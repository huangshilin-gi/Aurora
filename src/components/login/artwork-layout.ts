type Size = { width: number; height: number };
type Placement = { x: number; y: number; angle: number };
type Drift = Placement & { vx: number; vy: number };

const driftPresets: readonly Drift[] = [
  { x: .24, y: .34, vx: 7, vy: -4, angle: -7 }, { x: .56, y: .24, vx: -6, vy: 5, angle: 6 },
  { x: .34, y: .66, vx: 5, vy: 6, angle: -5 }, { x: .80, y: .72, vx: -8, vy: -3, angle: 8 },
  { x: .16, y: .80, vx: 6, vy: -5, angle: 5 }, { x: .64, y: .52, vx: -5, vy: -6, angle: -8 },
];
const stillPresets: readonly Placement[] = [
  { x: .22, y: .30, angle: -6 }, { x: .52, y: .18, angle: 5 },
  { x: .20, y: .56, angle: -4 }, { x: .78, y: .44, angle: 7 },
  { x: .42, y: .72, angle: -3 }, { x: .72, y: .76, angle: 4 },
];
const entrancePresets = [
  { x: 0, y: .20, cardX: -1.3, cardY: 0 }, { x: .34, y: 0, cardX: 0, cardY: -1.5 },
  { x: 0, y: .74, cardX: -1.2, cardY: 0 }, { x: .70, y: 1, cardX: 0, cardY: 1.3 },
  { x: .18, y: 1, cardX: 0, cardY: 1.2 }, { x: .58, y: 0, cardX: 0, cardY: -1.4 },
] as const;
const fraction = (value: number) => value - Math.floor(value);

export function getArtworkLayout(index: number, field: Size, card: Size) {
  // Keep the authored composition; spread additional cards without a fixed count limit.
  const generated: Drift = {
    x: .14 + .72 * fraction((index + 1) * .61803398875),
    y: .16 + .68 * fraction((index + 1) * .41421356237),
    vx: (index % 2 ? -1 : 1) * (5 + index % 4),
    vy: (index % 3 ? 1 : -1) * (3 + index % 4),
    angle: (index % 2 ? 1 : -1) * (4 + index % 5),
  };
  const drift = driftPresets[index] ?? generated;
  const still = stillPresets[index] ?? generated;
  const entrance = entrancePresets[index % entrancePresets.length];

  return {
    drift: { ...drift, x: field.width * drift.x, y: field.height * drift.y },
    still: { x: field.width * still.x, y: field.height * still.y, angle: still.angle },
    from: {
      x: field.width * entrance.x + card.width * entrance.cardX,
      y: field.height * entrance.y + card.height * entrance.cardY,
    },
  };
}
