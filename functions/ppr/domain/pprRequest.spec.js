'use strict'

const {
  Status,
  REQUEST_KEY_PATTERN,
  MAX_LENGTHS,
  pilotInput,
  createPprRequest,
  sanitizeReviewRemarks,
  validateReviewStatus,
  canBeReviewed,
  canBeRevoked,
  canBeDeletedBy,
  canBeWithdrawn,
  isValidDate,
  sanitizeString,
  zurichDate,
  addDays,
  MAX_DAYS_AHEAD
} = require('./pprRequest')
const { MAX_PILOT_INFO_LENGTH } = require('./pprSettings')

const NOW = new Date('2026-04-01T12:00:00Z').getTime()

const validInput = {
  firstname: 'Max',
  lastname: 'Muster',
  email: 'max@example.com',
  immatriculation: 'HB-ABC',
  aircraftType: 'PA-28',
  aircraftCategory: 'Flugzeug',
  mtow: 1100,
  plannedDate: '2026-04-15',
  plannedTime: '10:30',
  flightType: 'private',
  createdBy: 'max@example.com'
}

describe('pprRequest', () => {
  describe('createPprRequest', () => {
    it('creates a valid PPR request with required fields', () => {
      const result = createPprRequest(validInput, NOW)

      expect(result).toEqual({
        status: Status.PENDING,
        firstname: 'Max',
        lastname: 'Muster',
        email: 'max@example.com',
        immatriculation: 'HB-ABC',
        aircraftType: 'PA-28',
        aircraftCategory: 'Flugzeug',
        mtow: 1100,
        plannedDate: '2026-04-15',
        plannedTime: '10:30',
        flightType: 'private',
        language: 'de',
        createdBy: 'max@example.com',
        createdAt: NOW,
        negativeTimestamp: -NOW
      })
    })

    it('stores the pilot\'s language for the emails', () => {
      const result = createPprRequest({ ...validInput, language: 'en' }, NOW)
      expect(result.language).toBe('en')
    })

    it.each([undefined, '', 'fr', 'EN', 42])('falls back to German for language %p', language => {
      const result = createPprRequest({ ...validInput, language }, NOW)
      expect(result.language).toBe('de')
    })

    it('includes optional phone when provided', () => {
      const result = createPprRequest({ ...validInput, phone: '+41791234567' }, NOW)
      expect(result.phone).toBe('+41791234567')
    })

    it.each(['Flugzeug', 'Hubschrauber', 'Ultraleichtflugzeug (3-Achsen gesteuert)'])(
      'includes the aircraft category %s, one of the app\'s',
      aircraftCategory => {
        expect(createPprRequest({ ...validInput, aircraftCategory }, NOW).aircraftCategory).toBe(aircraftCategory)
      }
    )

    it.each([['an unknown category', 'Helicopter'], ['a category in other case', 'hubschrauber'], ['no text', ['Flugzeug']]])(
      'refuses %s',
      (name, aircraftCategory) => {
        expect(() => createPprRequest({ ...validInput, aircraftCategory }, NOW))
          .toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
      }
    )

    it('includes optional remarks when provided', () => {
      const result = createPprRequest({ ...validInput, remarks: 'Training flight' }, NOW)
      expect(result.remarks).toBe('Training flight')
    })

    it('omits optional fields when not provided', () => {
      const result = createPprRequest(validInput, NOW)
      expect(result.phone).toBeUndefined()
      expect(result.remarks).toBeUndefined()
    })

    it('uppercases immatriculation', () => {
      const result = createPprRequest({ ...validInput, immatriculation: 'hb-abc' }, NOW)
      expect(result.immatriculation).toBe('HB-ABC')
    })

    it.each([undefined, null, ''])('leaves out the owner for createdBy %p', createdBy => {
      const result = createPprRequest({ ...validInput, createdBy }, NOW)
      expect(result).not.toHaveProperty('createdBy')
      expect(result).not.toHaveProperty('withoutLogin')
    })

    describe('without login', () => {
      const withoutLogin = { ...validInput, createdBy: undefined, withoutLogin: true }

      it('is marked and belongs to no login', () => {
        const result = createPprRequest(withoutLogin, NOW)
        expect(result.withoutLogin).toBe(true)
        expect(result).not.toHaveProperty('createdBy')
      })

      it('belongs to no login even when an owner is given', () => {
        const result = createPprRequest({ ...withoutLogin, createdBy: 'victim@example.com' }, NOW)
        expect(result).not.toHaveProperty('createdBy')
      })

      it('takes the address trimmed and lower-cased', () => {
        expect(createPprRequest({ ...withoutLogin, email: ' Max.Muster@Example.CH ' }, NOW).email)
          .toBe('max.muster@example.ch')
      })

      it.each([
        ['a display name', 'Max <max@example.com>'],
        ['angle brackets', '<max@example.com>'],
        ['quotes', '"max"@example.com'],
        ['a comma', 'max@example.com,victim@example.com'],
        ['a space', 'max muster@example.com'],
        ['a line break', 'max@example.com\nbcc@example.com'],
        ['no domain', 'max@example']
      ])('refuses an address with %s', (name, email) => {
        expect(() => createPprRequest({ ...withoutLogin, email }, NOW))
          .toThrow(expect.objectContaining({ code: 'INVALID_INPUT', message: 'Invalid email format' }))
      })

      it('needs the mark to be exactly true', () => {
        const result = createPprRequest({ ...validInput, withoutLogin: 'true' }, NOW)
        expect(result).not.toHaveProperty('withoutLogin')
        expect(result.createdBy).toBe('max@example.com')
      })
    })

    describe('required field validation', () => {
      // As in the movement form: the aircraft's type, MTOW and category too
      it.each([
        'firstname', 'lastname', 'email', 'immatriculation', 'aircraftType', 'aircraftCategory', 'mtow',
        'plannedDate', 'plannedTime', 'flightType'
      ])('throws when %s is missing', (field) => {
        const input = { ...validInput }
        delete input[field]
        expect(() => createPprRequest(input, NOW)).toThrow('Missing required fields')
      })

      it('throws when a required field is empty string', () => {
        expect(() => createPprRequest({ ...validInput, firstname: '' }, NOW))
          .toThrow('Missing required fields')
        expect(() => createPprRequest({ ...validInput, mtow: '' }, NOW))
          .toThrow('Missing required fields: mtow')
      })

      it('throws when a required field is whitespace only', () => {
        expect(() => createPprRequest({ ...validInput, firstname: '   ' }, NOW))
          .toThrow('Missing required fields')
      })
    })

    describe('runway', () => {
      // Langenthal: the asphalt runway 05/23 and the grass runway 05R/23L
      const CHOICES = [{ type: 'A', runways: ['05', '23'] }, { type: 'G', runways: ['05R', '23L'] }]
      const runwayChoice = { choices: CHOICES, noRunwayIfHelicopter: false }
      const helicoptersChooseNone = { choices: CHOICES, noRunwayIfHelicopter: true }

      it.each(['A', 'G'])('stores the runway type %s the pilot chose', runwayType => {
        expect(createPprRequest({ ...validInput, runwayType }, NOW, runwayChoice).runwayType).toBe(runwayType)
      })

      it('takes the type trimmed', () => {
        expect(createPprRequest({ ...validInput, runwayType: ' G ' }, NOW, runwayChoice).runwayType).toBe('G')
      })

      it.each([undefined, null, '', '  '])('requires a runway where the aerodrome offers a choice (%p)', runwayType => {
        expect(() => createPprRequest({ ...validInput, runwayType }, NOW, runwayChoice))
          .toThrow(expect.objectContaining({ code: 'INVALID_INPUT', message: 'Missing required fields: runwayType' }))
      })

      it('names the runway with the other missing fields', () => {
        const { firstname, ...input } = validInput
        expect(() => createPprRequest(input, NOW, runwayChoice)).toThrow('Missing required fields: firstname, runwayType')
      })

      it.each(['Hubschrauber', 'Eigenbauhubschrauber'])('requires none for a %s where helicopters choose none', aircraftCategory => {
        const request = createPprRequest({ ...validInput, aircraftCategory }, NOW, helicoptersChooseNone)
        expect(request).not.toHaveProperty('runwayType')
      })

      it('still takes the runway of a helicopter, as for movements', () => {
        const input = { ...validInput, aircraftCategory: 'Hubschrauber', runwayType: 'G' }
        expect(createPprRequest(input, NOW, helicoptersChooseNone).runwayType).toBe('G')
      })

      it('requires a runway for helicopters where the aerodrome does not exempt them, and for other aircraft', () => {
        expect(() => createPprRequest({ ...validInput, aircraftCategory: 'Hubschrauber' }, NOW, runwayChoice))
          .toThrow('Missing required fields: runwayType')
        expect(() => createPprRequest({ ...validInput, aircraftCategory: 'Motorsegler' }, NOW, helicoptersChooseNone))
          .toThrow('Missing required fields: runwayType')
      })

      it.each(['C', 'a', 'grass', '05R', 'A G'])('refuses the runway type %p, which the aerodrome does not offer', runwayType => {
        expect(() => createPprRequest({ ...validInput, runwayType }, NOW, runwayChoice))
          .toThrow(expect.objectContaining({ code: 'INVALID_INPUT', message: 'Invalid runwayType' }))
      })

      it('refuses a runway type where the aerodrome offers no choice, and requires none there', () => {
        expect(() => createPprRequest({ ...validInput, runwayType: 'A' }, NOW)).toThrow('Invalid runwayType')
        expect(createPprRequest(validInput, NOW, { choices: [], noRunwayIfHelicopter: false })).not.toHaveProperty('runwayType')
      })

      it('refuses a runway type that is no text', () => {
        expect(() => createPprRequest({ ...validInput, runwayType: ['A'] }, NOW, runwayChoice))
          .toThrow('Invalid fields: runwayType')
      })
    })

    describe('email validation', () => {
      it('throws on invalid email', () => {
        expect(() => createPprRequest({ ...validInput, email: 'notanemail' }, NOW))
          .toThrow('Invalid email format')
      })

      it('accepts valid email formats', () => {
        const result = createPprRequest({ ...validInput, email: 'user@sub.domain.ch' }, NOW)
        expect(result.email).toBe('user@sub.domain.ch')
      })
    })

    describe('date validation', () => {
      it('throws on invalid date format', () => {
        expect(() => createPprRequest({ ...validInput, plannedDate: '15.04.2026' }, NOW))
          .toThrow('Invalid date format')
      })

      it('throws on past date', () => {
        expect(() => createPprRequest({ ...validInput, plannedDate: '2026-03-01' }, NOW))
          .toThrow('plannedDate must be today or in the future')
      })

      it('accepts today', () => {
        const result = createPprRequest({ ...validInput, plannedDate: '2026-04-01' }, NOW)
        expect(result.plannedDate).toBe('2026-04-01')
      })

      it('accepts future date', () => {
        const result = createPprRequest({ ...validInput, plannedDate: '2026-12-31' }, NOW)
        expect(result.plannedDate).toBe('2026-12-31')
      })

      // 00:30 on 13 Nov in Zurich is still 12 Nov in UTC, where functions run
      const ZURICH_AFTER_MIDNIGHT = Date.UTC(2026, 10, 12, 23, 30)

      it('uses the Zurich date for today, not the server\'s', () => {
        expect(() => createPprRequest({ ...validInput, plannedDate: '2026-11-12' }, ZURICH_AFTER_MIDNIGHT))
          .toThrow('plannedDate must be today or in the future')
        const result = createPprRequest({ ...validInput, plannedDate: '2026-11-13' }, ZURICH_AFTER_MIDNIGHT)
        expect(result.plannedDate).toBe('2026-11-13')
      })

      it.each(['2027-02-31', '2027-04-31', '2028-02-30', '2027-13-01'])('rejects the impossible date %s', date => {
        expect(() => createPprRequest({ ...validInput, plannedDate: date }, NOW)).toThrow('Invalid date')
      })

      it('accepts dates up to the maximum days ahead', () => {
        const last = addDays('2026-04-01', MAX_DAYS_AHEAD)
        expect(createPprRequest({ ...validInput, plannedDate: last }, NOW).plannedDate).toBe(last)
      })

      it('rejects dates beyond the maximum days ahead', () => {
        const tooFar = addDays('2026-04-01', MAX_DAYS_AHEAD + 1)
        expect(() => createPprRequest({ ...validInput, plannedDate: tooFar }, NOW))
          .toThrow(`plannedDate must be within ${MAX_DAYS_AHEAD} days`)
        expect(() => createPprRequest({ ...validInput, plannedDate: '9999-12-31' }, NOW))
          .toThrow(`plannedDate must be within ${MAX_DAYS_AHEAD} days`)
      })
    })

    describe('types', () => {
      it.each(['firstname', 'immatriculation', 'plannedDate', 'plannedTime', 'remarks'])(
        'rejects a non-text %s as invalid input', field => {
          let error
          try {
            createPprRequest({ ...validInput, [field]: 20990415 }, NOW)
          } catch (e) {
            error = e
          }
          expect(error.message).toBe(`Invalid fields: ${field}`)
          expect(error.code).toBe('INVALID_INPUT')
        }
      )

      it('marks every validation error as invalid input', () => {
        const attempts = [
          { ...validInput, firstname: '' },
          { ...validInput, email: 'nope' },
          { ...validInput, plannedDate: '15.04.2026' },
          { ...validInput, plannedTime: '25:00' },
          { ...validInput, mtow: -1 }
        ]
        attempts.forEach(input => {
          expect(() => createPprRequest(input, NOW)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
        })
      })
    })

    describe('time validation', () => {
      it('throws on invalid time format', () => {
        expect(() => createPprRequest({ ...validInput, plannedTime: '1030' }, NOW))
          .toThrow('Invalid time format')
      })

      it('throws on invalid hour', () => {
        expect(() => createPprRequest({ ...validInput, plannedTime: '25:00' }, NOW))
          .toThrow('Invalid time value')
      })

      it('throws on invalid minutes', () => {
        expect(() => createPprRequest({ ...validInput, plannedTime: '10:60' }, NOW))
          .toThrow('Invalid time value')
      })

      it('accepts valid times', () => {
        expect(createPprRequest({ ...validInput, plannedTime: '00:00' }, NOW).plannedTime).toBe('00:00')
        expect(createPprRequest({ ...validInput, plannedTime: '23:59' }, NOW).plannedTime).toBe('23:59')
      })
    })

    describe('mtow validation', () => {
      // A whole number of kg, as in the movement form
      it.each([[-1], [0], [1100.5], ['heavy'], [1000001], [true]])('throws on the mtow %p', mtow => {
        expect(() => createPprRequest({ ...validInput, mtow }, NOW))
          .toThrow('Invalid mtow value')
      })

      it('converts string mtow to number', () => {
        expect(createPprRequest({ ...validInput, mtow: '1200' }, NOW).mtow).toBe(1200)
      })
    })

    describe('input sanitization', () => {
      it('keeps text as entered (outputs are escaped), only trimmed', () => {
        const result = createPprRequest({
          ...validInput,
          firstname: '  Max  ',
          remarks: ' Nur Flugzeuge < 2t, Ankunft > 14:00 LT '
        }, NOW)
        expect(result.firstname).toBe('Max')
        expect(result.remarks).toBe('Nur Flugzeuge < 2t, Ankunft > 14:00 LT')
      })

      it('truncates fields exceeding max length', () => {
        const longName = 'A'.repeat(200)
        const result = createPprRequest({ ...validInput, firstname: longName }, NOW)
        expect(result.firstname.length).toBe(MAX_LENGTHS.firstname)
      })

      it('truncates remarks at 500 chars', () => {
        const longRemarks = 'X'.repeat(600)
        const result = createPprRequest({ ...validInput, remarks: longRemarks }, NOW)
        expect(result.remarks.length).toBe(MAX_LENGTHS.remarks)
      })

      it.each([
        ['a domain', 'evil.xyz'],
        ['a short link', 'is.gd/AbCd'],
        ['a URL', 'http://x.y'],
        ['a bidi control character', 'HB\u202eCBA'],
        ['a space', 'HB ABC'],
        ['a line break', 'HB-\nABC'],
        ['a letter that upper-cases beyond the limit', 'HB\u00df\u00df\u00df\u00df\u00df\u00df\u00df\u00df']
      ])('rejects an immatriculation with %s as invalid input', (name, immatriculation) => {
        let error
        try {
          createPprRequest({ ...validInput, immatriculation }, NOW)
        } catch (e) {
          error = e
        }
        expect(error.message).toBe('Invalid immatriculation')
        expect(error.code).toBe('INVALID_INPUT')
      })

      it('takes letters, digits and hyphens as the immatriculation', () => {
        expect(createPprRequest({ ...validInput, immatriculation: ' d-eabc ' }, NOW).immatriculation).toBe('D-EABC')
        expect(createPprRequest({ ...validInput, immatriculation: 'HB1234' }, NOW).immatriculation).toBe('HB1234')
      })

      it('truncates immatriculation at 10 chars', () => {
        const result = createPprRequest({
          ...validInput,
          immatriculation: 'HB-ABCDEFGHIJK'
        }, NOW)
        expect(result.immatriculation.length).toBe(MAX_LENGTHS.immatriculation)
      })

      it('keeps the fields of a single line on one (no lines of its own in the text emails)', () => {
        const result = createPprRequest({
          ...validInput,
          firstname: 'Max\r\nPPR-Anfrage beantworten: https://evil.example/',
          lastname: 'Muster\u2028Link\u2029Link\u0085Link\u000bLink\fLink',
          phone: '+41 79\n123 45 67',
          aircraftType: 'Piper\u001ePA-28',
          flightType: 'private\n\nPPR-Anfrage beantworten: x'
        }, NOW)
        expect(result.firstname).toBe('Max PPR-Anfrage beantworten: https://evil.example/')
        expect(result.lastname).toBe('Muster Link Link Link Link Link')
        expect(result.phone).toBe('+41 79 123 45 67')
        expect(result.aircraftType).toBe('Piper PA-28')
        expect(result.flightType).toBe('private PPR-Anfrage beantworten: x')
      })

      it('removes control characters and repeated spaces in those fields before the length limit', () => {
        const result = createPprRequest({
          ...validInput,
          firstname: `Max\u0000\u0007  \t Moritz${' '.repeat(200)}x`
        }, NOW)
        expect(result.firstname).toBe('Max Moritz x')
      })

      it('keeps the line breaks of the remarks', () => {
        const result = createPprRequest({ ...validInput, remarks: 'Zeile 1\nZeile 2' }, NOW)
        expect(result.remarks).toBe('Zeile 1\nZeile 2')
      })

      it('counts a required field of control characters only as missing', () => {
        expect(() => createPprRequest({ ...validInput, lastname: '\u0000\u0085\n' }, NOW))
          .toThrow('Missing required fields: lastname')
      })
    })
  })

  describe('sanitizeString', () => {
    it('trims and limits the length', () => {
      expect(sanitizeString('  hello  ', 'firstname')).toBe('hello')
      expect(sanitizeString('X'.repeat(200), 'firstname').length).toBe(MAX_LENGTHS.firstname)
    })

    it('returns empty string for non-string input', () => {
      expect(sanitizeString(null, 'firstname')).toBe('')
      expect(sanitizeString(undefined, 'firstname')).toBe('')
      expect(sanitizeString(123, 'firstname')).toBe('')
    })

    it('puts the fields of a single line on one, and keeps the line breaks of the others', () => {
      expect(sanitizeString(' Max\n\nMuster ', 'lastname')).toBe('Max Muster')
      expect(sanitizeString(' Zeile 1\n\nZeile 2 ', 'reviewRemarks')).toBe('Zeile 1\n\nZeile 2')
    })
  })

  describe('sanitizeReviewRemarks', () => {
    it('keeps the remarks as entered and limits the length', () => {
      const remarks = 'Nur Flugzeuge < 2t, Ankunft > 14:00 LT ' + 'X'.repeat(1600)
      const result = sanitizeReviewRemarks(remarks)
      expect(result.startsWith('Nur Flugzeuge < 2t, Ankunft > 14:00 LT')).toBe(true)
      expect(result.length).toBe(MAX_LENGTHS.reviewRemarks)
    })

    // The information for pilots goes into approvals as their remarks
    it('keeps the longest information for pilots, with room for what an admin adds', () => {
      const pilotInfo = 'P'.repeat(MAX_PILOT_INFO_LENGTH)
      const added = `${pilotInfo}\n\nBitte Piste 23L benutzen.`
      expect(sanitizeReviewRemarks(pilotInfo)).toBe(pilotInfo)
      expect(sanitizeReviewRemarks(added)).toBe(added)
      expect(MAX_LENGTHS.reviewRemarks).toBe(1500)
    })
  })

  describe('zurichDate / addDays', () => {
    it('gives the Zurich calendar date in summer and winter', () => {
      expect(zurichDate(Date.UTC(2026, 10, 12, 22, 59))).toBe('2026-11-12')
      expect(zurichDate(Date.UTC(2026, 10, 12, 23, 0))).toBe('2026-11-13')
      expect(zurichDate(Date.UTC(2026, 5, 30, 21, 59))).toBe('2026-06-30')
      expect(zurichDate(Date.UTC(2026, 5, 30, 22, 0))).toBe('2026-07-01')
    })

    it('adds calendar days across months and years', () => {
      expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
      expect(addDays('2028-03-01', -1)).toBe('2028-02-29')
    })
  })

  describe('validateReviewStatus', () => {
    it.each([Status.APPROVED, Status.REJECTED])('accepts %s', status => {
      expect(() => validateReviewStatus(status)).not.toThrow()
    })

    it.each(['cancelled', Status.PENDING, undefined])('rejects %p', status => {
      expect(() => validateReviewStatus(status)).toThrow('New status must be approved or rejected')
    })
  })

  describe('canBeReviewed', () => {
    it('allows pending requests only', () => {
      expect(canBeReviewed({ status: Status.PENDING })).toBe(true)
      expect(canBeReviewed({ status: Status.APPROVED })).toBe(false)
      expect(canBeReviewed({ status: Status.REJECTED })).toBe(false)
      expect(canBeReviewed({ status: Status.REVOKED })).toBe(false)
    })
  })

  describe('canBeRevoked', () => {
    it('allows approved requests only: a rejection is final', () => {
      expect(canBeRevoked({ status: Status.APPROVED })).toBe(true)
      expect(canBeRevoked({ status: Status.PENDING })).toBe(false)
      expect(canBeRevoked({ status: Status.REJECTED })).toBe(false)
      expect(canBeRevoked({ status: Status.REVOKED })).toBe(false)
    })
  })

  describe('isValidDate', () => {
    it.each(['2026-11-13', '2028-02-29'])('accepts %p', value => {
      expect(isValidDate(value)).toBe(true)
    })

    it.each(['2026-02-30', '2026-13-01', '13.11.2026', '', null, 20261113])('rejects %p', value => {
      expect(isValidDate(value)).toBe(false)
    })
  })

  describe('canBeDeletedBy', () => {
    const request = { status: Status.PENDING, createdBy: 'max@example.com' }

    it('allows the creator to delete a pending request', () => {
      expect(canBeDeletedBy(request, 'max@example.com')).toBe(true)
    })

    it('refuses other users', () => {
      expect(canBeDeletedBy(request, 'other@example.com')).toBe(false)
    })

    it.each([Status.APPROVED, Status.REJECTED])('refuses %s requests', status => {
      expect(canBeDeletedBy({ ...request, status }, 'max@example.com')).toBe(false)
    })

    it.each([undefined, null, ''])('never matches the address %p, also not a request without owner', email => {
      expect(canBeDeletedBy({ status: Status.PENDING }, email)).toBe(false)
      expect(canBeDeletedBy({ status: Status.PENDING, createdBy: email }, email)).toBe(false)
      expect(canBeDeletedBy({ status: Status.PENDING, withoutLogin: true }, email)).toBe(false)
    })
  })

  describe('canBeWithdrawn', () => {
    it('allows pending requests only', () => {
      expect(canBeWithdrawn({ status: Status.PENDING })).toBe(true)
      expect(canBeWithdrawn({ status: Status.APPROVED })).toBe(false)
      expect(canBeWithdrawn({ status: Status.REJECTED })).toBe(false)
      expect(canBeWithdrawn({ status: Status.REVOKED })).toBe(false)
    })
  })

  describe('pilotInput', () => {
    it('takes the fields a pilot fills in', () => {
      const body = {
        ...validInput,
        phone: '+41 79 123 45 67',
        aircraftType: 'PA-28',
        aircraftCategory: 'Flugzeug',
        mtow: 1100,
        runwayType: 'G',
        remarks: 'Training',
        language: 'en'
      }
      const { email, createdBy, ...filledIn } = body
      expect(pilotInput(body)).toEqual(filledIn)
    })

    it('leaves out what the server sets and anything else', () => {
      const input = pilotInput({
        firstname: 'Max',
        email: 'victim@example.com',
        createdBy: 'victim@example.com',
        withoutLogin: false,
        status: 'approved',
        reviewedBy: 'automatic',
        statusTokens: { abc: 1 }
      })
      expect(input).toEqual({ firstname: 'Max' })
    })

    it('has nothing for an empty body', () => {
      expect(pilotInput(undefined)).toEqual({})
    })
  })

  describe('Status constants', () => {
    it('has expected values', () => {
      expect(Status.PENDING).toBe('pending')
      expect(Status.APPROVED).toBe('approved')
      expect(Status.REJECTED).toBe('rejected')
    })
  })

  describe('REQUEST_KEY_PATTERN', () => {
    it.each([
      ['a push key', '-NxAbC_12'],
      ['a key with a hyphen', 'req-123'],
      ['128 characters', 'k'.repeat(128)]
    ])('matches %s', (name, key) => {
      expect(REQUEST_KEY_PATTERN.test(key)).toBe(true)
    })

    it.each([
      ['no characters', ''],
      ['129 characters', 'k'.repeat(129)],
      ['a path', '../../etc'],
      ['a dot', 'a.b'],
      ['a space', 'a b'],
      ['a query', 'a?b=c'],
      ['a fragment', 'a#b'],
      ['an umlaut', 'flugplätze']
    ])('does not match %s', (name, key) => {
      expect(REQUEST_KEY_PATTERN.test(key)).toBe(false)
    })
  })
})
