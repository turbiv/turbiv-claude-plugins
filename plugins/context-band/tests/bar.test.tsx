import { expect, test } from 'claude-code/testing'

import { barAlt, barSvg } from '../hooks/bar'

const BAND = {
  plugin: 'context-band',
  component: 'AbovePrompt',
  surface: 'desktop',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 140,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

// Where the fill rests, and where it glides from.
const restsAt = (svg: string) => svg.match(/\.f \{ transform: translateX\((-?[\d.]+)px\)/)?.[1]
const glidesFrom = (svg: string) => svg.match(/from \{ transform: translateX\((-?[\d.]+)px\)/)?.[1]
const fillOf = (svg: string) => svg.match(/class="f"[^>]*fill="([^"]+)"/)?.[1]

test('the fill stands where the percent is, and any use at all shows', () => {
  expect(restsAt(barSvg(0))).toBe('-80')
  expect(restsAt(barSvg(null))).toBe('-80')
  expect(restsAt(barSvg(1))).toBe('-78')
  expect(restsAt(barSvg(50))).toBe('-40')
  expect(restsAt(barSvg(100))).toBe('0')
})

test('a reading out of range is held to the bar', () => {
  expect(restsAt(barSvg(140))).toBe('0')
  expect(restsAt(barSvg(-5))).toBe('-80')
  expect(restsAt(barSvg(49.6))).toBe(restsAt(barSvg(50)))
})

test('the bar glides from the level it showed before', () => {
  expect(glidesFrom(barSvg(31, 25))).toBe('-60')
  expect(restsAt(barSvg(31, 25))).toBe('-55.2')
  // Compaction: back from nearly full.
  expect(glidesFrom(barSvg(11, 94))).toBe('-4.8')
  // At rest, and with no reading before, it starts where it stands.
  expect(glidesFrom(barSvg(31))).toBe(restsAt(barSvg(31)))
  expect(glidesFrom(barSvg(31, null))).toBe('-80')
})

test('green below 40%, amber from 40%, red from 85%', () => {
  expect(fillOf(barSvg(39))).toBe('#4FB55A')
  expect(fillOf(barSvg(40))).toBe('#E0A020')
  expect(fillOf(barSvg(84))).toBe('#E0A020')
  expect(fillOf(barSvg(85))).toBe('#E5483A')
})

test('the same reading always draws the same picture, so a redraw does not restart it', () => {
  expect(barSvg(42, 38)).toBe(barSvg(42, 38))
  expect(barSvg(42, 38)).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  expect(barSvg(42, 38)).toMatch(/prefers-reduced-motion/)
})

test('the bar says how full the context is', () => {
  expect(barAlt(58)).toBe('Context 58% full')
  expect(barAlt(null)).toBe('Context not measured yet')
})

// ---- in the band ----

const start = async ($: any, on: any) => {
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.authorize', () => ({ value: { handle: 'h', kind: 'api-key' } }))
  // A terminal surface alone, so the Spotify poll never starts.
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: 50_000, window: 200_000, percent: 25 },
      rateLimits: [],
    },
  }))
  on('session.measure', (_: unknown, e: { changed: string[] }) => ({ changed: e.changed }))
  on('clock.now', () => ({ value: Date.now() }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
}

const measure = ($: any, percent: number) =>
  $.session.measure({
    context: { tokens: percent * 2_000, window: 200_000, percent },
    rateLimits: [],
    changed: ['context'],
  })

const barIn = async ($: any) => {
  const ui = await $.ui.mount(BAND)
  const svgs = await ui.findAll({ type: 'Svg' })
  const texts = (await ui.findAll({ type: 'Text' })).map((t: { text: string }) => t.text)
  await ui.unmount()
  const bar = svgs.find((s: any) => /^Context /.test(s.props?.alt ?? ''))

  return { bar: bar?.props, texts: texts.join('|') }
}

test('the band draws the bar beside its percent, with no squares or brain', async ($, on) => {
  await start($, on)
  const { bar, texts } = await barIn($)

  expect(bar?.alt).toBe('Context 25% full')
  expect(bar?.source).toBe(barSvg(25))
  expect(texts).toMatch(/25%/)
  expect(texts).not.toMatch(/■|🧠/)
  // The separator before the bar ends at its dot: the gap after it is the row's.
  expect(texts.split('|')).toContain('  ·')
})

test('a new reading glides from the last one, and a repeat of it keeps the picture', async ($, on) => {
  await start($, on)
  await measure($, 31)
  const first = (await barIn($)).bar

  expect(first?.source).toBe(barSvg(31, 25))

  await measure($, 31)

  expect((await barIn($)).bar?.source).toBe(first?.source)

  await measure($, 33)

  expect((await barIn($)).bar?.source).toBe(barSvg(33, 31))
})
