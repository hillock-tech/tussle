// Checks that two accent colors stay apart for common color vision deficiencies.
// Colors are simulated with the Machado et al. (2009) full-severity matrices for
// protanopia, deuteranopia and tritanopia, then compared in OKLab.

type RGB = [number, number, number]
type Matrix = [RGB, RGB, RGB]

const linear = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const rgb = (hex: string): RGB => [1, 3, 5].map((i) => linear(parseInt(hex.slice(i, i + 2), 16))) as RGB

export const vision: Record<string, Matrix> = {
  typical: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
}

const apply = (m: Matrix, v: RGB) =>
  m.map((r) => Math.min(1, Math.max(0, r[0] * v[0] + r[1] * v[1] + r[2] * v[2]))) as RGB

function oklab([r, g, b]: RGB): RGB {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

// Smallest OKLab distance (x100) between two colors across all simulated visions.
export function separation(a: string, b: string) {
  return Math.min(
    ...Object.values(vision).map((m) => {
      const x = oklab(apply(m, rgb(a)))
      const y = oklab(apply(m, rgb(b)))
      return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) * 100
    }),
  )
}

// Below this, two accents start to read as the same color for some viewers.
export const threshold = 8
export const alike = (a: string, b: string) => separation(a, b) < threshold

// WCAG contrast ratio between two colors.
export function contrast(a: string, b: string) {
  const y = (v: RGB) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]
  const [p, q] = [y(rgb(a)), y(rgb(b))]
  return (Math.max(p, q) + 0.05) / (Math.min(p, q) + 0.05)
}
