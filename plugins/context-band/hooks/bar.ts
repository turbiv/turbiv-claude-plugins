// The context bar: one flat colour in a rounded track, round at both ends,
// drawn as an SVG for each reading. A new reading is a new picture, and its
// animation starts again, so each picture glides the fill from where the last
// one stood (`from`) to the new level, then holds it. The same reading always
// gives the same picture, so a redraw for anything else leaves the bar still.

export const BAR_WIDTH = 80
export const BAR_HEIGHT = 10

export const AMBER_FROM = 40
export const RED_FROM = 85

// Fixed colours, not the theme's: the picture cannot read the theme, and these
// read on the dark band and the light one alike. The track is a see-through
// grey for the same reason.
const GREEN = '#4FB55A'
const AMBER = '#E0A020'
const RED = '#E5483A'
const TRACK = '#8884'

const GLIDE = '0.9s'

const colorOf = (percent: number): string =>
  percent >= RED_FROM ? RED : percent >= AMBER_FROM ? AMBER : GREEN

const clamp = (percent: number | null): number =>
  percent === null ? 0 : Math.min(100, Math.max(0, Math.round(percent)))

// The fill is as wide as the track and slides left out of it, so both its ends
// stay round. Any use at all shows at least 2 px of it.
const slide = (percent: number): number =>
  Number(((percent === 0 ? 0 : Math.max(2, (percent * BAR_WIDTH) / 100)) - BAR_WIDTH).toFixed(2))

// `percent`: the context used, 0 to 100, or null before the first reading.
// `from`: the level the bar showed before this reading; the reading itself
// when the bar is at rest.
export const barSvg = (percent: number | null, from: number | null = percent): string => {
  const to = clamp(percent)
  const start = clamp(from)

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${BAR_WIDTH} ${BAR_HEIGHT}"><style>` +
    `.f { transform: translateX(${slide(to)}px); animation: glide ${GLIDE} ease-out; }` +
    `@keyframes glide { from { transform: translateX(${slide(start)}px); } }` +
    `@media (prefers-reduced-motion: reduce) { .f { animation: none; } }</style>` +
    `<clipPath id="track"><rect width="${BAR_WIDTH}" height="${BAR_HEIGHT}" rx="${BAR_HEIGHT / 2}"/></clipPath>` +
    `<rect width="${BAR_WIDTH}" height="${BAR_HEIGHT}" rx="${BAR_HEIGHT / 2}" fill="${TRACK}"/>` +
    `<g clip-path="url(#track)"><rect class="f" width="${BAR_WIDTH}" height="${BAR_HEIGHT}" ` +
    `rx="${BAR_HEIGHT / 2}" fill="${colorOf(to)}"/></g></svg>`
  )
}

export const barAlt = (percent: number | null): string =>
  percent === null ? 'Context not measured yet' : `Context ${clamp(percent)}% full`
