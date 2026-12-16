// SVG pieces shared by the card scenes (160 x 56). Static markup only.

const wavePath = (y: number) => `M-40 ${y}q10-5 20 0${" t20 0".repeat(13)}V80H-40z`;

export const waves = (back: number, front: number) =>
  `<path class="card-wave card-wave-back" d="${wavePath(back)}"/><path class="card-wave" d="${wavePath(front)}"/>`;
