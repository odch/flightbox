'use strict'

const {
  normalizeAdminEmail,
  normalizeRetentionDays,
  isValidRetentionDays,
  normalizeAnswerMode,
  answerModeFromStore,
  normalizePilotInfo,
  pilotInfoFromStore,
  normalizeReceiptInfo,
  receiptInfoFromStore,
  normalizeClosures,
  closuresFromStore,
  normalizeManualAnswers,
  manualAnswersFromStore,
  MAX_MANUAL_MTOW,
  MAX_RETENTION_DAYS,
  MAX_PILOT_INFO_LENGTH,
  MAX_RECEIPT_INFO_LENGTH,
  MAX_CLOSURES,
  MAX_CLOSURE_REASON_LENGTH
} = require('./pprSettings')

// Langenthal: the asphalt runway 05/23 and the grass runway 05R/23L (the
// runway choices of the runways port)
const LSPL_CHOICES = [{ type: 'A', runways: ['05', '23'] }, { type: 'G', runways: ['05R', '23L'] }]

describe('pprSettings', () => {
  describe('normalizeAdminEmail', () => {
    it('keeps a valid address, trimmed', () => {
      expect(normalizeAdminEmail('  ppr@aerodrome.ch ')).toBe('ppr@aerodrome.ch')
    })

    it.each([undefined, null, '', '   '])('removes the address for %p', value => {
      expect(normalizeAdminEmail(value)).toBeNull()
    })

    it.each(['no-at-sign', 'a@b', 'two words@aerodrome.ch', `${'x'.repeat(250)}@aerodrome.ch`])(
      'rejects %p as invalid input', value => {
        expect(() => normalizeAdminEmail(value)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
      }
    )

    it('rejects a non-text value', () => {
      expect(() => normalizeAdminEmail(42)).toThrow('Invalid adminEmail')
    })
  })

  describe('normalizeRetentionDays', () => {
    it.each([1, 30, MAX_RETENTION_DAYS])('accepts %p days', days => {
      expect(normalizeRetentionDays(days)).toBe(days)
    })

    it.each([undefined, null, ''])('removes the retention for %p', value => {
      expect(normalizeRetentionDays(value)).toBeNull()
    })

    it.each([0, -5, 7.5, MAX_RETENTION_DAYS + 1, 999999999, '30'])('rejects %p as invalid input', value => {
      expect(() => normalizeRetentionDays(value)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
    })
  })

  describe('isValidRetentionDays', () => {
    it.each([1, 90, MAX_RETENTION_DAYS])('accepts %p', days => {
      expect(isValidRetentionDays(days)).toBe(true)
    })

    it.each([null, undefined, 0, 999999999, 7.5, '30'])('rejects %p', stored => {
      expect(isValidRetentionDays(stored)).toBe(false)
    })
  })

  describe('answer mode', () => {
    it.each(['manual', 'automatic'])('accepts %p', mode => {
      expect(normalizeAnswerMode(mode)).toBe(mode)
    })

    it.each([undefined, null, ''])('goes back to manual answers for %p', value => {
      expect(normalizeAnswerMode(value)).toBe('manual')
    })

    it.each(['auto', 'AUTOMATIC', true, 1])('rejects %p as invalid input', value => {
      expect(() => normalizeAnswerMode(value)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
    })

    it('reads anything but a stored automatic as manual', () => {
      expect(answerModeFromStore('automatic')).toBe('automatic')
      expect(answerModeFromStore('manual')).toBe('manual')
      expect(answerModeFromStore(null)).toBe('manual')
      expect(answerModeFromStore('approve-all')).toBe('manual')
    })
  })

  describe('information for pilots', () => {
    it('keeps the text, trimmed', () => {
      expect(normalizePilotInfo('  Runway 05/23\nLanding fee CHF 20  ')).toBe('Runway 05/23\nLanding fee CHF 20')
    })

    it.each([undefined, null, '', '   '])('removes it for %p', value => {
      expect(normalizePilotInfo(value)).toBeNull()
    })

    it('rejects a text that is too long or not a text', () => {
      expect(() => normalizePilotInfo('x'.repeat(MAX_PILOT_INFO_LENGTH + 1)))
        .toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
      expect(() => normalizePilotInfo(42)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
    })

    it('reads a stored text, or null', () => {
      expect(pilotInfoFromStore(' Hi ')).toBe('Hi')
      expect(pilotInfoFromStore('')).toBeNull()
      expect(pilotInfoFromStore(42)).toBeNull()
    })
  })

  describe('information for the receipt', () => {
    it('keeps the text, trimmed, up to its limit', () => {
      expect(normalizeReceiptInfo('  Bitte rufen Sie an:\n+41 79 000 00 00  ')).toBe('Bitte rufen Sie an:\n+41 79 000 00 00')
      expect(normalizeReceiptInfo('x'.repeat(MAX_RECEIPT_INFO_LENGTH))).toHaveLength(1000)
    })

    it.each([undefined, null, '', '   '])('removes it for %p', value => {
      expect(normalizeReceiptInfo(value)).toBeNull()
    })

    it('rejects a text that is too long or not a text, naming it', () => {
      expect(() => normalizeReceiptInfo('x'.repeat(MAX_RECEIPT_INFO_LENGTH + 1)))
        .toThrow(expect.objectContaining({ code: 'INVALID_INPUT', message: 'receiptInfo must be at most 1000 characters' }))
      expect(() => normalizeReceiptInfo(['x']))
        .toThrow(expect.objectContaining({ code: 'INVALID_INPUT', message: 'Invalid receiptInfo' }))
    })

    it('reads a stored text, or null', () => {
      expect(receiptInfoFromStore(' Hi ')).toBe('Hi')
      expect(receiptInfoFromStore(' \n ')).toBeNull()
      expect(receiptInfoFromStore({ text: 'Hi' })).toBeNull()
      expect(receiptInfoFromStore('x'.repeat(MAX_RECEIPT_INFO_LENGTH + 5))).toHaveLength(MAX_RECEIPT_INFO_LENGTH)
    })
  })

  describe('closures', () => {
    const closure = { from: '2026-11-19', to: '2026-11-21', reason: ' Runway works ' }

    it('keeps valid closures, trimmed and sorted by start', () => {
      const christmas = { from: '2026-12-24', to: '2026-12-24', reason: 'Christmas' }
      expect(normalizeClosures([christmas, closure])).toEqual([
        { from: '2026-11-19', to: '2026-11-21', reason: 'Runway works' },
        christmas
      ])
    })

    it.each([undefined, null])('has none for %p', value => {
      expect(normalizeClosures(value)).toEqual([])
    })

    it.each([
      ['not a list', 'closures'],
      ['an invalid start', [{ ...closure, from: '2026-11-31' }]],
      ['a missing end', [{ from: '2026-11-19', reason: 'x' }]],
      ['an end before the start', [{ ...closure, to: '2026-11-18' }]],
      ['no reason', [{ ...closure, reason: '  ' }]],
      ['a reason that is too long', [{ ...closure, reason: 'x'.repeat(MAX_CLOSURE_REASON_LENGTH + 1) }]],
      ['too many closures', Array.from({ length: MAX_CLOSURES + 1 }, () => closure)],
    ])('rejects %s as invalid input', (_, value) => {
      expect(() => normalizeClosures(value)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
    })

    it('reads stored closures, also from an object, and leaves out invalid ones', () => {
      const stored = {
        0: { from: '2026-12-24', to: '2026-12-24', reason: 'Christmas' },
        1: { from: '2026-11-19', to: '2026-11-21', reason: 'Runway works' },
        2: { from: 'soon', to: 'later', reason: 'broken' }
      }
      expect(closuresFromStore(stored)).toEqual([stored[1], stored[0]])
      expect(closuresFromStore(null)).toEqual([])
    })
  })

  describe('normalizeManualAnswers', () => {
    it('takes helicopters and a limit in kg', () => {
      expect(normalizeManualAnswers({ helicopters: true, mtowFrom: 2250 }))
        .toEqual({ helicopters: true, mtowFrom: 2250, runwayTypes: [] })
      expect(normalizeManualAnswers({ helicopters: false, mtowFrom: MAX_MANUAL_MTOW }))
        .toEqual({ helicopters: false, mtowFrom: MAX_MANUAL_MTOW, runwayTypes: [] })
    })

    it.each([
      [undefined], [null], [{}], [{ helicopters: null, mtowFrom: null }], [{ helicopters: false, mtowFrom: '' }],
      [{ runwayTypes: null }], [{ runwayTypes: [] }]
    ])('switches them off for the empty value %p', value => {
      expect(normalizeManualAnswers(value, LSPL_CHOICES)).toEqual({ helicopters: false, mtowFrom: null, runwayTypes: [] })
    })

    describe('runway types', () => {
      it('takes types the request form offers, each once, in its order', () => {
        expect(normalizeManualAnswers({ runwayTypes: ['G'] }, LSPL_CHOICES).runwayTypes).toEqual(['G'])
        expect(normalizeManualAnswers({ runwayTypes: ['G', 'A', 'G'] }, LSPL_CHOICES).runwayTypes).toEqual(['A', 'G'])
      })

      it('keeps the other manual answers', () => {
        expect(normalizeManualAnswers({ helicopters: true, mtowFrom: 2250, runwayTypes: ['G'] }, LSPL_CHOICES))
          .toEqual({ helicopters: true, mtowFrom: 2250, runwayTypes: ['G'] })
      })

      it.each([
        ['a type the form does not offer', ['C']],
        ['a type in another case', ['g']],
        ['a list with a number', [1]],
        ['a text', 'G'],
        ['an object', { 0: 'G' }]
      ])('refuses %s', (name, runwayTypes) => {
        expect(() => normalizeManualAnswers({ runwayTypes }, LSPL_CHOICES))
          .toThrow('manualAnswers.runwayTypes must be runway types the request form offers')
      })

      it('refuses any where the request form asks for no runway', () => {
        expect(() => normalizeManualAnswers({ runwayTypes: ['G'] }))
          .toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
        expect(() => normalizeManualAnswers({ runwayTypes: ['G'] }, []))
          .toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
      })
    })

    it.each([
      ['a list', []],
      ['a text', 'helicopters'],
      ['helicopters as text', { helicopters: 'yes' }],
      ['a limit of 0', { mtowFrom: 0 }],
      ['a negative limit', { mtowFrom: -2250 }],
      ['a limit with decimals', { mtowFrom: 2250.5 }],
      ['a limit as text', { mtowFrom: '2250' }],
      ['a limit above the largest', { mtowFrom: MAX_MANUAL_MTOW + 1 }]
    ])('refuses %s', (name, value) => {
      expect(() => normalizeManualAnswers(value)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
    })
  })

  describe('manualAnswersFromStore', () => {
    const none = { helicopters: false, mtowFrom: null, runwayTypes: [] }

    it('reads what is stored', () => {
      expect(manualAnswersFromStore({ helicopters: true, mtowFrom: 2250 }))
        .toEqual({ helicopters: true, mtowFrom: 2250, runwayTypes: [] })
      expect(manualAnswersFromStore({ helicopters: true, runwayTypes: ['G'] }, LSPL_CHOICES))
        .toEqual({ helicopters: true, mtowFrom: null, runwayTypes: ['G'] })
    })

    it('leaves out what is not valid', () => {
      expect(manualAnswersFromStore({ helicopters: 'true', mtowFrom: '2250' })).toEqual(none)
      expect(manualAnswersFromStore({ helicopters: true, mtowFrom: -1 })).toEqual({ ...none, helicopters: true })
      expect(manualAnswersFromStore(null)).toEqual(none)
      expect(manualAnswersFromStore('x')).toEqual(none)
      expect(manualAnswersFromStore({ runwayTypes: 'G' }, LSPL_CHOICES)).toEqual(none)
    })

    // The database returns a list as an object when its keys have gaps
    it('reads runway types stored as an object', () => {
      expect(manualAnswersFromStore({ runwayTypes: { 1: 'G' } }, LSPL_CHOICES).runwayTypes).toEqual(['G'])
    })

    it('leaves out runway types the request form no longer offers', () => {
      expect(manualAnswersFromStore({ runwayTypes: ['G', 'C'] }, LSPL_CHOICES).runwayTypes).toEqual(['G'])
      expect(manualAnswersFromStore({ helicopters: true, runwayTypes: ['G'] }))
        .toEqual({ helicopters: true, mtowFrom: null, runwayTypes: [] })
    })
  })
})
