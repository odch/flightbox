'use strict'

const submitRequest = require('./submitRequest')
const { MAX_PILOT_INFO_LENGTH } = require('../domain/pprSettings')

// 14:00 in Zurich
const NOW = new Date('2026-04-01T12:00:00Z').getTime()

const TOKEN = 'T'.repeat(43)
const HASH = 'a'.repeat(64)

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

// Langenthal: the asphalt runway 05/23 and the grass runway 05R/23L
const LSPL_RUNWAYS = {
  choices: [{ type: 'A', runways: ['05', '23'] }, { type: 'G', runways: ['05R', '23L'] }],
  noRunwayIfHelicopter: true
}
const NO_RUNWAY_CHOICE = { choices: [], noRunwayIfHelicopter: false }

function createMockDeps({
  adminEmail = 'admin@aero.ch', answerSettings = {}, aerodromeStatus = null, runwayChoice = NO_RUNWAY_CHOICE
} = {}) {
  return {
    repository: {
      save: jest.fn().mockResolvedValue({ key: 'req-123' })
    },
    notifier: {
      notifyRequestSubmitted: jest.fn().mockResolvedValue(),
      notifyRequestReceived: jest.fn().mockResolvedValue(),
      notifyRequestReviewed: jest.fn().mockResolvedValue()
    },
    settings: {
      getAdminEmail: jest.fn().mockResolvedValue(adminEmail),
      getAnswerSettings: jest.fn().mockResolvedValue({
        answerMode: null, pilotInfo: null, closures: null, manualAnswers: null, ...answerSettings
      })
    },
    aerodromeStatus: {
      getCurrent: jest.fn().mockResolvedValue(aerodromeStatus)
    },
    statusTokens: {
      create: jest.fn(() => ({ token: TOKEN, hash: HASH }))
    },
    runways: {
      getRunwayChoice: jest.fn(() => runwayChoice)
    }
  }
}

describe('submitRequest', () => {
  describe('manual answers', () => {
    it('saves a pending request and returns its key, status and status token', async () => {
      const deps = createMockDeps()
      const result = await submitRequest(deps, validInput, NOW)

      expect(result).toEqual({ key: 'req-123', status: 'pending', statusToken: TOKEN, emailSent: true })
      expect(deps.repository.save).toHaveBeenCalledTimes(1)

      const saved = deps.repository.save.mock.calls[0][0]
      expect(saved.status).toBe('pending')
      expect(saved.firstname).toBe('Max')
      expect(saved.email).toBe('max@example.com')
      expect(saved.immatriculation).toBe('HB-ABC')
      expect(saved.reviewedBy).toBeUndefined()
    })

    it('notifies the admin with the saved request including its key, and sends the pilot a receipt', async () => {
      const deps = createMockDeps()
      await submitRequest(deps, validInput, NOW)

      expect(deps.notifier.notifyRequestSubmitted).toHaveBeenCalledTimes(1)
      const [request, adminEmail] = deps.notifier.notifyRequestSubmitted.mock.calls[0]
      expect(request.key).toBe('req-123')
      expect(request.firstname).toBe('Max')
      expect(adminEmail).toBe('admin@aero.ch')
      expect(deps.notifier.notifyRequestReceived).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'req-123', status: 'pending', email: 'max@example.com' }), TOKEN, null
      )
      expect(deps.notifier.notifyRequestReviewed).not.toHaveBeenCalled()
    })

    it('warns when no notification address is set, and still sends the receipt', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
      const deps = createMockDeps({ adminEmail: null })

      await submitRequest(deps, validInput, NOW)

      expect(deps.notifier.notifyRequestSubmitted).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledWith('No PPR notification address is set, request not announced:', 'req-123')
      expect(deps.notifier.notifyRequestReceived).toHaveBeenCalledTimes(1)
      warn.mockRestore()
    })
  })

  describe('status token', () => {
    it('is saved with the request as a hash only, with the time it was issued', async () => {
      const deps = createMockDeps()
      await submitRequest(deps, validInput, NOW)

      const saved = deps.repository.save.mock.calls[0][0]
      expect(saved.statusTokens).toEqual({ [HASH]: NOW })
      expect(JSON.stringify(saved)).not.toContain(TOKEN)
    })

    it('reaches the pilot\'s email as an argument of its own, not with the request', async () => {
      const deps = createMockDeps()
      await submitRequest(deps, validInput, NOW)

      const [request, token] = deps.notifier.notifyRequestReceived.mock.calls[0]
      expect(token).toBe(TOKEN)
      expect(JSON.stringify(request)).not.toContain(TOKEN)
      expect(JSON.stringify(deps.notifier.notifyRequestSubmitted.mock.calls[0])).not.toContain(TOKEN)
    })

    it('is not created for invalid input', async () => {
      const deps = createMockDeps()

      await expect(submitRequest(deps, { ...validInput, plannedTime: '25:00' }, NOW)).rejects.toThrow()
      expect(deps.statusTokens.create).not.toHaveBeenCalled()
    })
  })

  describe('without login', () => {
    const withoutLogin = { ...validInput, createdBy: undefined, email: 'Max@Example.com', withoutLogin: true }

    it('saves a request that is marked and belongs to no login', async () => {
      const deps = createMockDeps()
      const result = await submitRequest(deps, withoutLogin, NOW)

      expect(result).toEqual({ key: 'req-123', status: 'pending', statusToken: TOKEN, emailSent: true })
      const saved = deps.repository.save.mock.calls[0][0]
      expect(saved.withoutLogin).toBe(true)
      expect(saved).not.toHaveProperty('createdBy')
      expect(saved.email).toBe('max@example.com')
    })

    it('sends the receipt to the address given, and the admin the marked request', async () => {
      const deps = createMockDeps()
      await submitRequest(deps, withoutLogin, NOW)

      expect(deps.notifier.notifyRequestReceived).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'max@example.com', withoutLogin: true }), TOKEN, null
      )
      expect(deps.notifier.notifyRequestSubmitted).toHaveBeenCalledWith(
        expect.objectContaining({ withoutLogin: true }), 'admin@aero.ch'
      )
    })

    it('is answered automatically as configured', async () => {
      const deps = createMockDeps({ answerSettings: { answerMode: 'automatic', pilotInfo: 'Runway 05/23' } })
      const result = await submitRequest(deps, withoutLogin, NOW)

      expect(result).toEqual({ key: 'req-123', status: 'approved', reviewRemarks: 'Runway 05/23', statusToken: TOKEN, emailSent: true })
    })
  })

  describe('automatic answers', () => {
    const automatic = { answerMode: 'automatic', pilotInfo: 'Runway 05/23, landing fee CHF 20' }

    it('saves the request approved with the information for pilots', async () => {
      const deps = createMockDeps({ answerSettings: automatic })
      const result = await submitRequest(deps, validInput, NOW)

      expect(result).toEqual({
        key: 'req-123', status: 'approved', reviewRemarks: 'Runway 05/23, landing fee CHF 20', statusToken: TOKEN,
        emailSent: true
      })
      expect(deps.repository.save.mock.calls[0][0]).toEqual(expect.objectContaining({
        status: 'approved',
        reviewedBy: 'automatic',
        reviewedAt: NOW,
        reviewRemarks: 'Runway 05/23, landing fee CHF 20',
        statusTokens: { [HASH]: NOW }
      }))
    })

    it('keeps the longest information for pilots whole', async () => {
      const pilotInfo = `Piste 05/23, Volte Süd\n${'X'.repeat(MAX_PILOT_INFO_LENGTH - 23)}`
      const deps = createMockDeps({ answerSettings: { answerMode: 'automatic', pilotInfo } })
      const result = await submitRequest(deps, validInput, NOW)

      expect(pilotInfo).toHaveLength(MAX_PILOT_INFO_LENGTH)
      expect(result.reviewRemarks).toBe(pilotInfo)
      expect(deps.repository.save.mock.calls[0][0].reviewRemarks).toBe(pilotInfo)
    })

    it('sends the pilot the approval with the status token instead of a receipt, and the admin the request', async () => {
      const deps = createMockDeps({ answerSettings: automatic })
      await submitRequest(deps, validInput, NOW)

      expect(deps.notifier.notifyRequestReviewed).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'req-123', status: 'approved', email: 'max@example.com' }), TOKEN
      )
      expect(deps.notifier.notifyRequestReceived).not.toHaveBeenCalled()
      expect(deps.notifier.notifyRequestSubmitted).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'req-123', status: 'approved' }), 'admin@aero.ch'
      )
    })

    it('needs no notification address: nobody has to answer', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
      const deps = createMockDeps({ adminEmail: null, answerSettings: automatic })

      await submitRequest(deps, validInput, NOW)

      expect(warn).not.toHaveBeenCalled()
      expect(deps.notifier.notifyRequestReviewed).toHaveBeenCalledTimes(1)
      warn.mockRestore()
    })

    it('approves without remarks when there is no information for pilots', async () => {
      const deps = createMockDeps({ answerSettings: { answerMode: 'automatic' } })
      const result = await submitRequest(deps, validInput, NOW)

      expect(result).toEqual({ key: 'req-123', status: 'approved', statusToken: TOKEN, emailSent: true })
      expect(deps.repository.save.mock.calls[0][0].reviewRemarks).toBeUndefined()
    })
  })

  describe('manual answers for some aircraft', () => {
    // lszm: all helicopters, other aircraft from 2250 kg
    const lszm = { answerMode: 'automatic', pilotInfo: 'Runway 05/23', manualAnswers: { helicopters: true, mtowFrom: 2250 } }
    const helicopter = { ...validInput, aircraftType: 'R44', aircraftCategory: 'Hubschrauber', mtow: 1134 }

    it('leaves a helicopter to an admin and saves why', async () => {
      const deps = createMockDeps({ answerSettings: lszm })
      const result = await submitRequest(deps, helicopter, NOW)

      expect(result).toEqual({ key: 'req-123', status: 'pending', statusToken: TOKEN, emailSent: true })
      const saved = deps.repository.save.mock.calls[0][0]
      expect(saved).toEqual(expect.objectContaining({ status: 'pending', manualAnswer: { reason: 'helicopter' } }))
      expect(saved.reviewedBy).toBeUndefined()
      expect(deps.notifier.notifyRequestReceived).toHaveBeenCalledTimes(1)
      expect(deps.notifier.notifyRequestSubmitted).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'pending', manualAnswer: { reason: 'helicopter' } }), 'admin@aero.ch'
      )
    })

    it('leaves an aircraft from the MTOW limit on to an admin', async () => {
      const deps = createMockDeps({ answerSettings: lszm })
      await submitRequest(deps, { ...validInput, mtow: 2250 }, NOW)

      expect(deps.repository.save.mock.calls[0][0].manualAnswer).toEqual({ reason: 'mtow', mtowFrom: 2250 })
    })

    it('approves a lighter airplane automatically, without a reason', async () => {
      const deps = createMockDeps({ answerSettings: lszm })
      const result = await submitRequest(deps, validInput, NOW)

      expect(result.status).toBe('approved')
      expect(deps.repository.save.mock.calls[0][0]).not.toHaveProperty('manualAnswer')
    })

    it('rejects a helicopter for a closure, without a reason for an admin', async () => {
      const closures = [{ from: '2026-04-15', to: '2026-04-15', reason: 'Air show' }]
      const deps = createMockDeps({ answerSettings: { ...lszm, closures } })
      const result = await submitRequest(deps, helicopter, NOW)

      expect(result.status).toBe('rejected')
      expect(deps.repository.save.mock.calls[0][0]).not.toHaveProperty('manualAnswer')
    })

    it('saves no reason with manual answers', async () => {
      const deps = createMockDeps({ answerSettings: { ...lszm, answerMode: 'manual' } })
      await submitRequest(deps, helicopter, NOW)

      expect(deps.repository.save.mock.calls[0][0]).not.toHaveProperty('manualAnswer')
    })

    it('warns about a missing notification address for a request left to an admin', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
      const deps = createMockDeps({ adminEmail: null, answerSettings: lszm })

      await submitRequest(deps, helicopter, NOW)

      expect(warn).toHaveBeenCalledWith('No PPR notification address is set, request not announced:', 'req-123')
      warn.mockRestore()
    })
  })

  describe('information for the receipt', () => {
    const receiptInfo = 'Bitte kontaktieren Sie den Flugplatzchef unter +41 79 000 00 00.'
    const helicopter = { ...validInput, aircraftType: 'R44', aircraftCategory: 'Hubschrauber', mtow: 1134 }

    it('goes with the receipt of a pending request and back to the form, not into the request', async () => {
      const deps = createMockDeps({ answerSettings: { receiptInfo } })
      const result = await submitRequest(deps, validInput, NOW)

      expect(result).toEqual({ key: 'req-123', status: 'pending', receiptInfo, statusToken: TOKEN, emailSent: true })
      expect(deps.notifier.notifyRequestReceived).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'req-123', status: 'pending' }), TOKEN, receiptInfo
      )
      expect(JSON.stringify(deps.repository.save.mock.calls[0][0])).not.toContain('Flugplatzchef')
      expect(JSON.stringify(deps.notifier.notifyRequestSubmitted.mock.calls[0])).not.toContain('Flugplatzchef')
    })

    it('goes with a request automatic answers leave to an admin', async () => {
      const deps = createMockDeps({
        answerSettings: { answerMode: 'automatic', pilotInfo: 'Runway 05/23', manualAnswers: { helicopters: true }, receiptInfo }
      })
      const result = await submitRequest(deps, helicopter, NOW)

      expect(result.receiptInfo).toBe(receiptInfo)
      expect(deps.notifier.notifyRequestReceived.mock.calls[0][2]).toBe(receiptInfo)
    })

    it.each([
      ['an automatic approval', { answerMode: 'automatic', pilotInfo: 'Runway 05/23' }],
      ['a rejection for a closure', { closures: [{ from: '2026-04-15', to: '2026-04-15', reason: 'Air show' }] }]
    ])('does not go with %s', async (name, answerSettings) => {
      const deps = createMockDeps({ answerSettings: { ...answerSettings, receiptInfo } })
      const result = await submitRequest(deps, validInput, NOW)

      expect(result).not.toHaveProperty('receiptInfo')
      expect(deps.notifier.notifyRequestReceived).not.toHaveBeenCalled()
      expect(deps.notifier.notifyRequestReviewed).toHaveBeenCalledWith(expect.anything(), TOKEN)
    })

    it.each([
      ['  Call 079 000 00 00\n', 'Call 079 000 00 00'],
      ['  ', null],
      [42, null]
    ])('is %p as stored, trimmed, and none while blank or invalid', async (stored, expected) => {
      const deps = createMockDeps({ answerSettings: { receiptInfo: stored } })
      const result = await submitRequest(deps, validInput, NOW)

      expect(deps.notifier.notifyRequestReceived.mock.calls[0][2]).toBe(expected)
      expect(result.receiptInfo).toBe(expected === null ? undefined : expected)
    })
  })

  describe('closed aerodrome', () => {
    it('rejects a request within a closure with its reason, also with manual answers', async () => {
      const deps = createMockDeps({
        answerSettings: { closures: { 0: { from: '2026-04-14', to: '2026-04-16', reason: 'Runway works' } } }
      })
      const result = await submitRequest(deps, validInput, NOW)

      expect(result).toEqual({ key: 'req-123', status: 'rejected', reviewRemarks: 'Runway works', statusToken: TOKEN, emailSent: true })
      expect(deps.repository.save.mock.calls[0][0]).toEqual(expect.objectContaining({
        status: 'rejected', reviewedBy: 'automatic', reviewRemarks: 'Runway works'
      }))
      expect(deps.notifier.notifyRequestReviewed).toHaveBeenCalledWith(expect.objectContaining({ status: 'rejected' }), TOKEN)
      expect(deps.notifier.notifyRequestReceived).not.toHaveBeenCalled()
    })

    it('rejects a request for today while the aerodrome status is closed', async () => {
      const deps = createMockDeps({ aerodromeStatus: { status: 'closed', details: 'Thunderstorms' } })
      const result = await submitRequest(deps, { ...validInput, plannedDate: '2026-04-01' }, NOW)

      expect(result).toEqual({ key: 'req-123', status: 'rejected', reviewRemarks: 'Thunderstorms', statusToken: TOKEN, emailSent: true })
    })

    it('ignores closures stored invalidly', async () => {
      const deps = createMockDeps({ answerSettings: { closures: { 0: { from: 'soon', to: 'later', reason: 'x' } } } })

      expect((await submitRequest(deps, validInput, NOW)).status).toBe('pending')
    })

    it('still accepts requests when the aerodrome status cannot be read', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)
      const deps = createMockDeps()
      deps.aerodromeStatus.getCurrent.mockRejectedValue(new Error('DB error'))

      const result = await submitRequest(deps, { ...validInput, plannedDate: '2026-04-01' }, NOW)

      expect(result.status).toBe('pending')
      error.mockRestore()
    })
  })

  it('propagates validation errors from domain', async () => {
    const deps = createMockDeps()
    const badInput = { ...validInput, email: 'invalid' }

    await expect(submitRequest(deps, badInput, NOW)).rejects.toThrow('Invalid email format')
    expect(deps.repository.save).not.toHaveBeenCalled()
  })

  describe('runway', () => {
    it('saves the runway the pilot chose where the aerodrome offers a choice, and announces it', async () => {
      const deps = createMockDeps({ runwayChoice: LSPL_RUNWAYS })
      await submitRequest(deps, { ...validInput, runwayType: 'G' }, NOW)

      expect(deps.repository.save.mock.calls[0][0].runwayType).toBe('G')
      expect(deps.notifier.notifyRequestSubmitted.mock.calls[0][0].runwayType).toBe('G')
      expect(deps.notifier.notifyRequestReceived.mock.calls[0][0].runwayType).toBe('G')
    })

    it('refuses a request without runway there, before saving or sending anything', async () => {
      const deps = createMockDeps({ runwayChoice: LSPL_RUNWAYS })

      await expect(submitRequest(deps, validInput, NOW)).rejects.toThrow('Missing required fields: runwayType')
      expect(deps.statusTokens.create).not.toHaveBeenCalled()
      expect(deps.repository.save).not.toHaveBeenCalled()
      expect(deps.notifier.notifyRequestSubmitted).not.toHaveBeenCalled()
    })

    it('takes a helicopter without runway where helicopters choose none', async () => {
      const deps = createMockDeps({ runwayChoice: LSPL_RUNWAYS })
      await submitRequest(deps, { ...validInput, aircraftCategory: 'Hubschrauber' }, NOW)

      expect(deps.repository.save.mock.calls[0][0]).not.toHaveProperty('runwayType')
    })

    it('saves no runway where the aerodrome offers no choice', async () => {
      const deps = createMockDeps()
      await submitRequest(deps, validInput, NOW)

      expect(deps.runways.getRunwayChoice).toHaveBeenCalledTimes(1)
      expect(deps.repository.save.mock.calls[0][0]).not.toHaveProperty('runwayType')
    })

    describe('answered by an admin', () => {
      // lspl: automatic answers, but helicopters and the grass runway by the
      // aerodrome management
      const lspl = {
        answerMode: 'automatic', pilotInfo: 'Volte Süd', manualAnswers: { helicopters: true, runwayTypes: ['G'] }
      }

      it('leaves a request for the grass runway to an admin, with the reason', async () => {
        const deps = createMockDeps({ answerSettings: lspl, runwayChoice: LSPL_RUNWAYS })
        const result = await submitRequest(deps, { ...validInput, runwayType: 'G' }, NOW)

        expect(result.status).toBe('pending')
        expect(deps.repository.save.mock.calls[0][0]).toEqual(expect.objectContaining({
          status: 'pending', runwayType: 'G', manualAnswer: { reason: 'runway', runwayType: 'G' }
        }))
        expect(deps.notifier.notifyRequestReceived).toHaveBeenCalled()
      })

      it('approves a request for the asphalt runway automatically', async () => {
        const deps = createMockDeps({ answerSettings: lspl, runwayChoice: LSPL_RUNWAYS })
        const result = await submitRequest(deps, { ...validInput, runwayType: 'A' }, NOW)

        expect(result).toEqual(expect.objectContaining({ status: 'approved', reviewRemarks: 'Volte Süd' }))
        expect(deps.repository.save.mock.calls[0][0]).not.toHaveProperty('manualAnswer')
      })

      // E.g. after the runways changed: the stored type is no choice any more
      it('ignores runway types the request form does not offer', async () => {
        const deps = createMockDeps({
          answerSettings: { ...lspl, manualAnswers: { runwayTypes: ['G'] } }, runwayChoice: NO_RUNWAY_CHOICE
        })
        const result = await submitRequest(deps, validInput, NOW)

        expect(result.status).toBe('approved')
      })
    })
  })

  it('propagates repository errors, without emails', async () => {
    const deps = createMockDeps()
    deps.repository.save.mockRejectedValue(new Error('DB error'))

    await expect(submitRequest(deps, validInput, NOW)).rejects.toThrow('DB error')
    expect(deps.notifier.notifyRequestReceived).not.toHaveBeenCalled()
  })

  it('succeeds even when the notifications fail', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const deps = createMockDeps({ answerSettings: { answerMode: 'automatic' } })
    deps.notifier.notifyRequestSubmitted.mockRejectedValue(new Error('SMTP down'))
    deps.notifier.notifyRequestReviewed.mockImplementation(() => { throw new Error('SMTP down') })

    const result = await submitRequest(deps, validInput, NOW)
    expect(result).toEqual({ key: 'req-123', status: 'approved', statusToken: TOKEN, emailSent: false })
    expect(error).toHaveBeenCalledTimes(2)
    error.mockRestore()
  })

  it('tells that the pilot\'s email was sent also when the aerodrome\'s fails', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const deps = createMockDeps()
    deps.notifier.notifyRequestSubmitted.mockRejectedValue(new Error('SMTP down'))

    const result = await submitRequest(deps, validInput, NOW)

    expect(result.emailSent).toBe(true)
    expect(error).toHaveBeenCalledWith('Failed to send PPR notification for request', 'req-123')
    error.mockRestore()
  })

  it('succeeds even when the receipt fails, tells so, and logs only the key', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const deps = createMockDeps()
    deps.notifier.notifyRequestReceived.mockRejectedValue(new Error('SMTP down'))

    const result = await submitRequest(deps, validInput, NOW)

    expect(result).toEqual({ key: 'req-123', status: 'pending', statusToken: TOKEN, emailSent: false })
    expect(error).toHaveBeenCalledWith('Failed to send the PPR receipt for request', 'req-123')
    error.mockRestore()
  })

  it('sends both emails at the same time', async () => {
    const deps = createMockDeps({ answerSettings: { answerMode: 'automatic' } })
    let sendSubmitted
    deps.notifier.notifyRequestSubmitted.mockReturnValue(new Promise(resolve => { sendSubmitted = resolve }))

    const submitted = submitRequest(deps, validInput, NOW)
    await new Promise(resolve => setTimeout(resolve, 0))

    // The pilot's answer is on its way while the admin's email is not sent yet
    expect(deps.notifier.notifyRequestReviewed).toHaveBeenCalledTimes(1)
    sendSubmitted()
    await expect(submitted).resolves.toEqual({ key: 'req-123', status: 'approved', statusToken: TOKEN, emailSent: true })
  })
})
