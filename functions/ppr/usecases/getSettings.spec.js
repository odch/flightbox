'use strict'

const getSettings = require('./getSettings')

const NO_ANSWER_SETTINGS = { answerMode: null, pilotInfo: null, closures: null, manualAnswers: null, receiptInfo: null }

// The runway choices of the request form (the runways port): none, and
// those of Langenthal, with the asphalt runway 05/23 and the grass runway
// 05R/23L
const NO_RUNWAYS = { getRunwayChoice: () => ({ choices: [], noRunwayIfHelicopter: false }) }
const LSPL_RUNWAYS = {
  getRunwayChoice: () => ({
    choices: [{ type: 'A', runways: ['05', '23'] }, { type: 'G', runways: ['05R', '23L'] }],
    noRunwayIfHelicopter: true
  })
}

function createSettings(adminEmail, retentionDays, answerSettings = NO_ANSWER_SETTINGS) {
  return {
    getAdminEmail: jest.fn().mockResolvedValue(adminEmail),
    getRetentionDays: jest.fn().mockResolvedValue(retentionDays),
    getAnswerSettings: jest.fn().mockResolvedValue(answerSettings)
  }
}

describe('getSettings', () => {
  it('returns all settings', async () => {
    const closures = [{ from: '2026-11-19', to: '2026-11-21', reason: 'Runway works' }]
    const manualAnswers = { helicopters: true, mtowFrom: 2250, runwayTypes: [] }
    const settings = createSettings('ppr@aerodrome.ch', 60, {
      answerMode: 'automatic', pilotInfo: 'Runway 05/23', closures, manualAnswers, receiptInfo: 'Call 079 123 45 67'
    })

    expect(await getSettings({ runways: NO_RUNWAYS, settings })).toEqual({
      adminEmail: 'ppr@aerodrome.ch',
      retentionDays: 60,
      answerMode: 'automatic',
      pilotInfo: 'Runway 05/23',
      closures,
      manualAnswers,
      receiptInfo: 'Call 079 123 45 67'
    })
  })

  it('returns the defaults for settings that are not set', async () => {
    expect(await getSettings({ runways: NO_RUNWAYS, settings: createSettings(null, null) })).toEqual({
      adminEmail: null,
      retentionDays: null,
      answerMode: 'manual',
      pilotInfo: null,
      closures: [],
      manualAnswers: { helicopters: false, mtowFrom: null, runwayTypes: [] },
      receiptInfo: null
    })
  })

  it('reports invalid stored answer settings the way they are used', async () => {
    const result = await getSettings({
      runways: NO_RUNWAYS,
      settings: createSettings(null, null, {
        answerMode: 'yes',
        pilotInfo: 42,
        closures: { 0: { from: 'x' } },
        manualAnswers: { helicopters: 'yes', mtowFrom: -1 },
        receiptInfo: ['Call me']
      })
    })
    expect(result).toEqual(expect.objectContaining({
      answerMode: 'manual',
      pilotInfo: null,
      closures: [],
      manualAnswers: { helicopters: false, mtowFrom: null, runwayTypes: [] },
      receiptInfo: null
    }))
  })

  it('returns the runway types of the manual answers the request form offers', async () => {
    const settings = createSettings(null, null, {
      ...NO_ANSWER_SETTINGS, answerMode: 'automatic', manualAnswers: { helicopters: true, runwayTypes: ['G', 'C'] }
    })

    expect((await getSettings({ settings, runways: LSPL_RUNWAYS })).manualAnswers)
      .toEqual({ helicopters: true, mtowFrom: null, runwayTypes: ['G'] })
    expect((await getSettings({ settings, runways: NO_RUNWAYS })).manualAnswers)
      .toEqual({ helicopters: true, mtowFrom: null, runwayTypes: [] })
  })

  it('returns the receipt\'s information trimmed, and blank as none', async () => {
    const settings = text => createSettings(null, null, { ...NO_ANSWER_SETTINGS, receiptInfo: text })

    expect((await getSettings({ runways: NO_RUNWAYS, settings: settings('  Call 079 123 45 67\n') })).receiptInfo)
      .toBe('Call 079 123 45 67')
    expect((await getSettings({ runways: NO_RUNWAYS, settings: settings(' \n ') })).receiptInfo).toBeNull()
  })

  it.each([999999999, '30', 0])('reports the invalid stored retention %p as null (the default applies)', async stored => {
    const result = await getSettings({ runways: NO_RUNWAYS, settings: createSettings(null, stored) })
    expect(result.retentionDays).toBeNull()
  })
})
