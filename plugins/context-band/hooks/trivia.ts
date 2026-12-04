import type { Fact } from './facts'

// The facts that need no record: fixed trivia, the clock and the calendar.
// Everything is worked out by arithmetic from `now`, in the computer's local
// time: the runtime may have no Intl time zone data. The moon, the equinox and
// the Chinese new year are approximations, good to a day.

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

const pad = (n: number): string => String(n).padStart(2, '0')

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

const isLeap = (year: number): boolean => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0

const nextLeapYear = (year: number): number => {
  let y = year + 1

  while (!isLeap(y)) y++

  return y
}

// Whole days between two calendar dates, immune to the clock changing.
const dayNumber = (year: number, month: number, day: number): number => Math.round(Date.UTC(year, month, day) / DAY_MS)

const isPrime = (n: number): boolean => {
  if (n < 2) return false

  for (let d = 2; d * d <= n; d++) if (n % d === 0) return false

  return true
}

// ---- the moon ----

const RAD = Math.PI / 180

const wrap = (degrees: number): number => ((degrees % 360) + 360) % 360

// The moon's phase angle in degrees (0 full, 180 new) from the low-accuracy
// series in Meeus, Astronomical Algorithms, chapter 48: about a percent of
// the lit part, which is more than the band needs.
const phaseAngle = (at: number): number => {
  const t = (at / DAY_MS + 2_440_587.5 - 2_451_545) / 36_525
  const d = 297.8501921 + 445267.1114034 * t - 0.0018819 * t * t
  const m = 357.5291092 + 35999.0502909 * t
  const mm = 134.9633964 + 477198.8675055 * t + 0.0087414 * t * t
  const sin = (deg: number): number => Math.sin(deg * RAD)

  return wrap(
    180 -
      d -
      6.289 * sin(mm) +
      2.1 * sin(m) -
      1.274 * sin(2 * d - mm) -
      0.658 * sin(2 * d) -
      0.214 * sin(2 * mm) -
      0.11 * sin(d),
  )
}

export const moonLit = (at: number): number => Math.round(((1 + Math.cos(phaseAngle(at) * RAD)) / 2) * 100)

// The phase angle falls through 0 (full) once a lunation: the day whose
// midnights have it on either side holds the full moon, so each full moon
// shows on exactly one local day.
const isFullMoonDay = (now: number): boolean => {
  const d = new Date(now)
  const from = phaseAngle(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime())
  const to = phaseAngle(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime())

  // The angle shrinks by about 12 degrees a day, so a jump up is the wrap.
  return to > from + 180
}

// ---- the March equinox ----

// Meeus, chapter 27: the mean March equinox, good to a day for 1000 to 3000.
const marchEquinox = (year: number): number => {
  const y = (year - 2000) / 1000
  const jd = 2_451_623.80984 + 365_242.37404 * y + 0.05169 * y * y - 0.00411 * y ** 3 - 0.00057 * y ** 4

  return (jd - 2_440_587.5) * DAY_MS
}

// ---- the Chinese new year ----

const ANIMALS = ['Rat', 'Ox', 'Tiger', 'Rabbit', 'Dragon', 'Snake', 'Horse', 'Goat', 'Monkey', 'Rooster', 'Dog', 'Pig']

// [month, day] of the new year, by year. Outside the table the fact is left
// out: the date follows the moon and is not worth a calendar library.
const LUNAR_NEW_YEAR: Record<number, [number, number]> = {
  2020: [1, 25],
  2021: [2, 12],
  2022: [2, 1],
  2023: [1, 22],
  2024: [2, 10],
  2025: [1, 29],
  2026: [2, 17],
  2027: [2, 6],
  2028: [1, 26],
  2029: [2, 13],
  2030: [2, 3],
  2031: [1, 23],
  2032: [2, 11],
  2033: [1, 31],
  2034: [2, 19],
  2035: [2, 8],
  2036: [1, 28],
  2037: [2, 15],
  2038: [2, 4],
  2039: [1, 24],
  2040: [2, 12],
}

const chineseAnimal = (year: number, month: number, day: number): string | null => {
  const start = LUNAR_NEW_YEAR[year]

  if (start === undefined) return null

  const isBefore = month < start[0] || (month === start[0] && day < start[1])
  const lunarYear = isBefore ? year - 1 : year

  return ANIMALS[(((lunarYear - 4) % 12) + 12) % 12] ?? null
}

// ---- the clock ----

// The hands of a 12-hour clock meet 11 times in 12 hours, at k * 720/11
// minutes: the minute that holds one of those instants.
const overlapMinutes = new Set(Array.from({ length: 11 }, (_, k) => Math.floor((k * 720) / 11)))

// The first clock change within the next week by the computer's rules, as
// whole days from today.
const clockChangeIn = (now: number): { days: number; at: number } | null => {
  const offset = new Date(now).getTimezoneOffset()

  for (let h = 1; h <= 7 * 24; h++) {
    const at = now + h * HOUR_MS

    if (new Date(at).getTimezoneOffset() !== offset) {
      const t = new Date(now)
      const c = new Date(at)

      return {
        days: dayNumber(c.getFullYear(), c.getMonth(), c.getDate()) - dayNumber(t.getFullYear(), t.getMonth(), t.getDate()),
        at,
      }
    }
  }

  return null
}

// Tokyo keeps UTC+9 all year.
const tokyoWeekday = (now: number): { weekday: number; isAhead: boolean } => {
  const tokyo = new Date(now + 9 * HOUR_MS)
  const here = new Date(now)
  const ahead =
    dayNumber(tokyo.getUTCFullYear(), tokyo.getUTCMonth(), tokyo.getUTCDate()) -
    dayNumber(here.getFullYear(), here.getMonth(), here.getDate())

  return { weekday: tokyo.getUTCDay(), isAhead: ahead > 0 }
}

const FIXED: [string, string][] = [
  ['crab-cast', 'A group of crabs is called a cast'],
  ['crab-legs', 'Crabs have ten legs, counting the claws'],
  ['crab-taste', 'Crabs can taste with their feet'],
  ['crab-teeth', 'Crabs have teeth in their stomachs'],
  ['crab-claw', 'A crab can grow back a lost claw'],
  ['crab-forwards', 'Some crabs walk forwards, not sideways'],
  ['crab-shapes', 'Crab shapes have evolved at least five times'],
  ['crab-spider', 'A Japanese spider crab can span 3.7 metres'],
  ['crab-coconut', 'Coconut crabs can climb trees'],
  ['crab-hermit', 'Hermit crabs line up to swap shells'],
  ['crab-boxer', 'Boxer crabs carry sea anemones as gloves'],
  ['crab-yeti', 'Yeti crabs farm bacteria on their claws'],
  ['crab-bridge', 'Christmas Island built a bridge for crabs'],
  ['crab-horseshoe', 'Horseshoe crabs are older than the dinosaurs'],
  ['sea-octopus', 'An octopus has three hearts and blue blood'],
  ['sea-starfish', 'Starfish have no brain, just a nerve ring'],
  ['tech-mouse', 'The first computer mouse was made of wood'],
  ['tech-website', 'You can still visit the first website'],
  ['tech-python', 'Python is named after Monty Python'],
  ['tech-javascript', 'The first JavaScript took ten days to write'],
  ['tech-java', 'Java was first called Oak'],
  ['tech-moth', 'A 1947 computer log has a real moth taped in'],
  ['tech-harddrive', 'The first hard drive held less than 4 MB'],
  ['tech-at-sign', 'The @ in email addresses dates from 1971'],
  ['tech-lo', 'The internet\'s first message was just "LO"'],
  ['tech-symbolics', 'The first .com name was symbolics.com'],
  ['tech-apollo', "Apollo's moon computer had 4 KB of RAM"],
  ['tech-git', 'Git hosted its own code within a week'],
  ['tech-webcam', 'The first webcam watched a coffee pot'],
  ['tech-ferris', "Rust's unofficial mascot is a crab: Ferris"],
  ['tech-php', 'PHP first meant Personal Home Page'],
  ['tech-teapot', 'Web error 418 means "I\'m a teapot"'],
]

const fact = (id: string, text: string, kind: Fact['kind'] = 'trivia'): Fact => ({ id, kind, text })

// The minute facts: only while the minute lasts.
const minuteFacts = (hour: number, minute: number): Fact[] => {
  const clock = `${pad(hour)}:${pad(minute)}`
  const digits = `${pad(hour)}${pad(minute)}`
  const out: Fact[] = []

  if (hour === 12 && minute === 34) out.push(fact('minute-1234', '12:34, all in a row', 'now'))

  if ((hour === 11 || hour === 22) && minute === hour) {
    out.push(fact('minute-four', `${clock}, four of a kind`, 'now'))
  } else if (digits === [...digits].reverse().join('')) {
    out.push(fact('minute-backwards', `${clock} reads the same backwards`, 'now'))
  }

  if (overlapMinutes.has(((hour * 60 + minute) % 720 + 720) % 720)) {
    out.push(fact('minute-hands', "The clock's hands overlap right now", 'now'))
  }

  return out
}

const dateFacts = (now: number): Fact[] => {
  const d = new Date(now)
  const year = d.getFullYear()
  const month = d.getMonth() + 1
  const day = d.getDate()
  const weekday = d.getDay()
  const out: Fact[] = []

  // The year so far, by the days: the clock changing an hour moves nothing.
  const dayOfYear = dayNumber(year, month - 1, day) - dayNumber(year, 0, 1)
  const daysInYear = isLeap(year) ? 366 : 365
  const done = Math.floor(((dayOfYear + (d.getHours() * 60 + d.getMinutes()) / 1_440) / daysInYear) * 100)

  if (done >= 1) out.push(fact('year-done', `The year is ${done}% done`))

  const tokyo = tokyoWeekday(now)

  if (tokyo.isAhead) out.push(fact('tokyo', `It's already ${WEEKDAYS[tokyo.weekday]} in Tokyo`))

  const lit = moonLit(now)

  if (lit >= 1) out.push(fact('moon', `The moon is ${lit}% lit right now`))

  const change = clockChangeIn(now)

  if (change !== null) {
    const name = WEEKDAYS[new Date(change.at).getDay()]
    const when = change.days === 0 ? 'today' : change.days <= 6 ? `this ${name}` : `next ${name}`

    out.push(fact('clocks-change', `The clocks change ${when}`))
  }

  // The weekend starts at midnight before Saturday.
  if (weekday === 5) {
    const hours = Math.ceil((new Date(year, month - 1, day + 1).getTime() - now) / HOUR_MS)

    out.push(fact('weekend', `The weekend starts in ${plural(hours, 'hour', 'hours')}`))
  }

  out.push(fact('seconds', `${(Math.round(now / 1e11) / 10).toFixed(1)} billion seconds since 1970`))

  if (!isLeap(year)) out.push(fact('leap-next', `The next leap year is ${nextLeapYear(year)}`))

  const animal = chineseAnimal(year, month, day)

  if (animal !== null) out.push(fact('chinese-year', `It is the Year of the ${animal}`))

  const stamp = year * 10_000 + month * 100 + day

  if (isPrime(stamp)) out.push(fact('date-prime', `Today's date, ${stamp}, is a prime number`))

  const daysInMonth = new Date(year, month, 0).getDate()
  const firstFriday = 1 + ((5 - new Date(year, month - 1, 1).getDay() + 7) % 7)

  if (firstFriday + 28 <= daysInMonth) out.push(fact('five-fridays', 'This month has five Fridays'))

  if (isFullMoonDay(now)) out.push(fact('full-moon', 'Full moon tonight: bigger tides for crabs'))

  if (weekday === 5 && day === 13) out.push(fact('friday-13', 'Friday the 13th: the crab crosses its claws'))

  if (month === 12) {
    let left = 0

    for (let later = day + 1; later <= 31; later++) if (new Date(year, 11, later).getDay() === 1) left++

    if (left >= 2) out.push(fact('mondays-left', `Only ${left} Mondays left this year`))
  }

  if (month === 1 && day === 1) out.push(fact('new-year', `Happy New Year: ${daysInYear} fresh days`))

  if (month === 1 && day >= 2 && day <= 5) out.push(fact('perihelion', 'Earth is closest to the Sun this week'))

  if (month === 2 && day === 29) out.push(fact('leap-day', `Leap day: the next one is in ${nextLeapYear(year)}`))

  if (month === 3 && day === 12) out.push(fact('web-birthday', `The web turns ${year - 1989} today`))

  if (month === 3 && day === 14) out.push(fact('pi-day', 'Pi Day: 3.14159265'))

  const equinox = new Date(marchEquinox(year))

  if (equinox.getMonth() === month - 1 && equinox.getDate() === day) {
    out.push(fact('equinox', 'Spring starts today, or autumn down south'))
  }

  return out
}

export const triviaFacts = (now: number): Fact[] => {
  const d = new Date(now)

  return [
    ...FIXED.map(([id, text]) => fact(id, text)),
    ...dateFacts(now),
    ...minuteFacts(d.getHours(), d.getMinutes()),
  ]
}
