const {
  buildCustomsPayload,
  getCustomsAircraftType,
  parseDuration,
  calculateArrivalTime,
  formatDate,
  toLocalDateTimeParts,
} = require('./buildCustomsPayload')

const makeSnapshot = (val) => ({
  exists: () => val !== null && val !== undefined,
  val: () => val,
})

// Minimal RTDB db mock keyed by path. Supports:
//   db.ref('/departures').child(key).once()
//   db.ref('/arrivals').child(key).once()
//   db.ref('/aerodromes').child(icao).once()
//   db.ref('/settings/customsDeclarationApp').once()
// `reads` records each path read ("/departures/<key>", "/aerodromes/<icao>",
// "/settings/customsDeclarationApp"); ref is a mock.
const makeDb = ({ departures = {}, arrivals = {}, aerodromes = {}, customsSettings = null }) => {
  const reads = []
  const childOf = (path, values) => ({
    child: (k) => ({
      once: async () => {
        reads.push(`${path}/${k}`)
        return makeSnapshot(values[k] ?? null)
      },
    }),
  })
  return {
    reads,
    ref: jest.fn((path) => {
      if (path === '/departures') {
        return childOf(path, departures)
      }
      if (path === '/arrivals') {
        return childOf(path, arrivals)
      }
      if (path === '/aerodromes') {
        return childOf(path, aerodromes)
      }
      if (path === '/settings/customsDeclarationApp') {
        return {
          once: async () => {
            reads.push(path)
            return makeSnapshot(customsSettings)
          },
        }
      }
      throw new Error(`unexpected ref path: ${path}`)
    }),
  }
}

// The route allows the owner or an admin; these cases are about the payload.
const ANYONE = { mayUse: () => true }

describe('functions/api/customs/buildCustomsPayload', () => {
  describe('pure helpers', () => {
    it('maps helicopter categories', () => {
      expect(getCustomsAircraftType('Hubschrauber')).toBe('helicopter')
      expect(getCustomsAircraftType('Eigenbauhubschrauber')).toBe('helicopter')
      expect(getCustomsAircraftType('Flugzeug')).toBe('airplane')
    })

    it('parses duration', () => {
      expect(parseDuration('01:30')).toEqual({ hours: 1, minutes: 30 })
      expect(parseDuration('00:45')).toEqual({ hours: 0, minutes: 45 })
    })

    it('adds duration to departure time', () => {
      expect(calculateArrivalTime('10:00', '01:30')).toBe('11:30')
      expect(calculateArrivalTime('23:30', '01:00')).toBe('00:30')
    })

    it('returns null arrival time when the base time is missing', () => {
      expect(calculateArrivalTime(null, '01:00')).toBeNull()
    })

    it('formats a local date as Swiss-German short date', () => {
      expect(formatDate('2026-08-17')).toBe('17.08.2026')
      expect(formatDate(null)).toBeNull()
    })

    it('splits an ISO-UTC dateTime into Europe/Zurich local parts (DST-aware)', () => {
      // 2026-08-17 is CEST (UTC+2): 08:00Z -> 10:00 local.
      expect(toLocalDateTimeParts('2026-08-17T08:00:00.000Z')).toEqual({
        localDate: '2026-08-17',
        localTime: '10:00',
      })
      // A winter date is CET (UTC+1): 08:00Z -> 09:00 local.
      expect(toLocalDateTimeParts('2026-01-15T08:00:00.000Z')).toEqual({
        localDate: '2026-01-15',
        localTime: '09:00',
      })
    })

    it('returns null parts for a missing/invalid dateTime', () => {
      expect(toLocalDateTimeParts(undefined)).toEqual({ localDate: null, localTime: null })
      expect(toLocalDateTimeParts('not-a-date')).toEqual({ localDate: null, localTime: null })
    })
  })

  describe('buildCustomsPayload', () => {
    const customsSettings = { aerodrome: 'LSZM', baseUrl: 'https://customs', accessToken: 't' }

    it('builds a departure payload from the stored movement (server-side)', async () => {
      const db = makeDb({
        departures: {
          'mov-1': {
            // Stored shape: a combined ISO-UTC dateTime + duration (NOT date/time).
            dateTime: '2026-08-17T08:00:00.000Z', // CEST -> 10:00 local
            duration: '01:30',
            location: 'LFLY',
            phone: '+41 79 000 00 00',
            email: 'pilot@example.ch',
            immatriculation: 'HBKLA',
            mtow: 1100,
            aircraftCategory: 'Flugzeug',
          },
        },
        aerodromes: { LFLY: { country: 'FR', name: 'LYON CORBAS AIRFIELD' } },
        customsSettings,
      })

      const payload = await buildCustomsPayload(db, 'departure', 'mov-1', ANYONE)

      expect(payload).toEqual({
        aerodromeId: 'lszm', // from server config, lowercased — never the client
        externalId: 'mov-1', // server-derived from the movement key
        data: {
          direction: 'departure',
          date: '17.08.2026', // derived from dateTime, not a raw (absent) date field
          phone: '+41 79 000 00 00',
          email: 'pilot@example.ch',
          registration: 'HBKLA',
          mtow: 1100,
          aircraftType: 'airplane',
          departureTime: '10:00',
          arrivalCountry: 'FR',
          arrivalLocation: 'LYON CORBAS AIRFIELD',
          arrivalTime: '11:30',
        },
      })
    })

    it('builds an arrival payload with departure-origin fields', async () => {
      const db = makeDb({
        arrivals: {
          'arr-9': {
            dateTime: '2026-08-17T12:00:00.000Z', // CEST -> 14:00 local
            location: 'EDNY',
            phone: '+49 1',
            email: 'g@example.de',
            immatriculation: 'DKABC',
            mtow: 900,
            aircraftCategory: 'Hubschrauber',
          },
        },
        aerodromes: { EDNY: { country: 'DE', name: 'Friedrichshafen' } },
        customsSettings,
      })

      const payload = await buildCustomsPayload(db, 'arrival', 'arr-9', ANYONE)

      expect(payload.externalId).toBe('arr-9')
      expect(payload.data).toMatchObject({
        direction: 'arrival',
        date: '17.08.2026',
        aircraftType: 'helicopter',
        arrivalTime: '14:00',
        departureCountry: 'DE',
        departureLocation: 'Friedrichshafen',
      })
      // Departure-direction-only fields must not be present on an arrival.
      expect(payload.data.departureTime).toBeUndefined()
      expect(payload.data.arrivalCountry).toBeUndefined()
    })

    it('returns null when the movement does not exist', async () => {
      const db = makeDb({ departures: {}, customsSettings })
      const payload = await buildCustomsPayload(db, 'departure', 'missing', ANYONE)
      expect(payload).toBeNull()
    })

    it('returns null for an unknown movement type', async () => {
      const db = makeDb({ customsSettings })
      const payload = await buildCustomsPayload(db, 'taxi', 'mov-1', ANYONE)
      expect(payload).toBeNull()
    })

    it('sets aerodromeId to null when customs is not configured', async () => {
      const db = makeDb({
        departures: { 'mov-2': { dateTime: '2026-08-17T07:00:00.000Z', duration: '00:30', location: 'LFLY', aircraftCategory: 'Flugzeug' } },
        aerodromes: { LFLY: { country: 'FR', name: 'Lyon' } },
        customsSettings: null,
      })
      const payload = await buildCustomsPayload(db, 'departure', 'mov-2', ANYONE)
      expect(payload.aerodromeId).toBeNull()
    })

    it('tolerates a missing aerodrome record (undefined country/name)', async () => {
      const db = makeDb({
        departures: { 'mov-3': { dateTime: '2026-08-17T07:00:00.000Z', duration: '00:30', location: 'ZZZZ', aircraftCategory: 'Flugzeug' } },
        aerodromes: {},
        customsSettings,
      })
      const payload = await buildCustomsPayload(db, 'departure', 'mov-3', ANYONE)
      expect(payload.data.arrivalCountry).toBeUndefined()
      expect(payload.data.arrivalLocation).toBeUndefined()
      // Date/time still resolve from dateTime even without the aerodrome record.
      expect(payload.data.date).toBe('17.08.2026')
      expect(payload.data.departureTime).toBe('09:00')
    })
  })

  // Who may use the movement is the caller's to decide (owner or admin,
  // functions/api/customs/prepopulatedFormRoute.js); without that check no
  // movement is read at all.
  describe('mayUse and the key', () => {
    const stored = {
      createdBy: 'pilot@example.ch',
      dateTime: '2026-08-17T08:00:00.000Z',
      duration: '01:30',
      location: 'LFLY',
      immatriculation: 'HBKLA',
      aircraftCategory: 'Flugzeug',
    }
    const dbWith = (movement = stored) => makeDb({
      departures: { 'mov-1': movement },
      aerodromes: { LFLY: { country: 'FR', name: 'Lyon' } },
      customsSettings: { aerodrome: 'LSZM' },
    })

    it.each([
      ['no options', undefined],
      ['empty options', {}],
      ['a mayUse that is no function', { mayUse: true }],
      ['null options', null],
    ])('rejects with a TypeError for %s, reading nothing', async (label, options) => {
      const db = dbWith()
      const call = options === undefined
        ? buildCustomsPayload(db, 'departure', 'mov-1')
        : buildCustomsPayload(db, 'departure', 'mov-1', options)

      await expect(call).rejects.toThrow(TypeError)
      expect(db.ref).not.toHaveBeenCalled()
    })

    it('answers null when mayUse refuses, reading nothing else', async () => {
      const db = dbWith()
      const mayUse = jest.fn(() => false)

      expect(await buildCustomsPayload(db, 'departure', 'mov-1', { mayUse })).toBeNull()
      expect(db.reads).toEqual(['/departures/mov-1'])
    })

    it('asks mayUse with the stored movement', async () => {
      const db = dbWith()
      const mayUse = jest.fn(() => true)

      const payload = await buildCustomsPayload(db, 'departure', 'mov-1', { mayUse })

      expect(mayUse).toHaveBeenCalledTimes(1)
      expect(mayUse).toHaveBeenCalledWith(stored)
      expect(payload).toMatchObject({ aerodromeId: 'lszm', externalId: 'mov-1', data: { registration: 'HBKLA' } })
    })

    it('does not ask mayUse when nothing is stored', async () => {
      const db = dbWith()
      const mayUse = jest.fn(() => true)

      expect(await buildCustomsPayload(db, 'departure', 'none', { mayUse })).toBeNull()
      expect(mayUse).not.toHaveBeenCalled()
      expect(db.reads).toEqual(['/departures/none'])
    })

    it.each(['a/b', 'a.b', '-x/../y', '', 'k'.repeat(129), 'a#b', 'a$b', 'a[1]', 7, null])(
      'answers null for the key %p without reading', async key => {
        const db = dbWith()

        expect(await buildCustomsPayload(db, 'departure', key, ANYONE)).toBeNull()
        expect(db.ref).not.toHaveBeenCalled()
      })

    it.each(['LS/ZH', 'a.b', 'LSZH#', '', 'X'.repeat(11)])(
      'does not read the aerodrome for the location %p, and still builds the payload', async location => {
        const db = dbWith({ ...stored, location })

        const payload = await buildCustomsPayload(db, 'departure', 'mov-1', ANYONE)

        expect(db.reads.filter(path => path.startsWith('/aerodromes'))).toEqual([])
        expect(payload.data).toMatchObject({ registration: 'HBKLA', date: '17.08.2026', departureTime: '10:00' })
        expect(payload.data.arrivalCountry).toBeUndefined()
      })

    it('reads the aerodrome of a well-formed location, upper-cased', async () => {
      const db = dbWith({ ...stored, location: 'lfly' })

      const payload = await buildCustomsPayload(db, 'departure', 'mov-1', ANYONE)

      expect(db.reads).toContain('/aerodromes/LFLY')
      expect(payload.data.arrivalCountry).toBe('FR')
    })
  })
})
