'use strict'

const mockOnce = jest.fn()
const mockUpdate = jest.fn()
const mockRef = jest.fn(() => ({ once: mockOnce, update: mockUpdate }))

jest.mock('firebase-admin/database', () => ({
  getDatabase: jest.fn(() => ({ ref: mockRef }))
}))

const settings = require('./firebasePprSettings')

describe('firebasePprSettings', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('reads the admin email from /settings/ppr/adminEmail', async () => {
    mockOnce.mockResolvedValue({ val: () => 'ppr@aerodrome.ch' })

    expect(await settings.getAdminEmail()).toBe('ppr@aerodrome.ch')
    expect(mockRef).toHaveBeenCalledWith('/settings/ppr/adminEmail')
  })

  it('returns null when no admin email is set', async () => {
    mockOnce.mockResolvedValue({ val: () => null })

    expect(await settings.getAdminEmail()).toBeNull()
  })

  it('reads the stored retention as it is', async () => {
    mockOnce.mockResolvedValue({ val: () => 90 })

    expect(await settings.getRetentionDays()).toBe(90)
    expect(mockRef).toHaveBeenCalledWith('/settings/ppr/retentionDays')
  })

  describe('answer settings', () => {
    it('reads answer mode, information for pilots, closures, manual answers and the receipt\'s information with one read of /settings/ppr', async () => {
      const closures = [{ from: '2026-11-19', to: '2026-11-21', reason: 'Runway works' }]
      const manualAnswers = { helicopters: true, mtowFrom: 2250 }
      const receiptInfo = 'Call 079 123 45 67'
      mockOnce.mockResolvedValue({
        val: () => ({
          adminEmail: 'ppr@aerodrome.ch', answerMode: 'automatic', pilotInfo: 'Runway 05/23', closures, manualAnswers, receiptInfo
        })
      })

      expect(await settings.getAnswerSettings())
        .toEqual({ answerMode: 'automatic', pilotInfo: 'Runway 05/23', closures, manualAnswers, receiptInfo })
      expect(mockRef).toHaveBeenCalledTimes(1)
      expect(mockRef).toHaveBeenCalledWith('/settings/ppr')
    })

    it('reads nulls when nothing is set', async () => {
      mockOnce.mockResolvedValue({ val: () => null })

      expect(await settings.getAnswerSettings())
        .toEqual({ answerMode: null, pilotInfo: null, closures: null, manualAnswers: null, receiptInfo: null })
    })
  })

  describe('saving', () => {
    it('writes the given settings in one update of /settings/ppr', async () => {
      const closures = [{ from: '2026-11-19', to: '2026-11-21', reason: 'Runway works' }]

      await settings.saveSettings({
        adminEmail: 'ppr@aerodrome.ch',
        retentionDays: 90,
        answerMode: 'automatic',
        pilotInfo: 'Runway 05/23',
        closures,
        manualAnswers: { helicopters: true, mtowFrom: 2250 },
        receiptInfo: 'Call 079 123 45 67'
      })

      expect(mockRef).toHaveBeenCalledTimes(1)
      expect(mockRef).toHaveBeenCalledWith('/settings/ppr')
      expect(mockUpdate).toHaveBeenCalledTimes(1)
      expect(mockUpdate).toHaveBeenCalledWith({
        adminEmail: 'ppr@aerodrome.ch',
        retentionDays: 90,
        answerMode: 'automatic',
        pilotInfo: 'Runway 05/23',
        closures,
        manualAnswers: { helicopters: true, mtowFrom: 2250 },
        receiptInfo: 'Call 079 123 45 67'
      })
    })

    it('removes empty settings, manual answers (the default) included', async () => {
      await settings.saveSettings({
        adminEmail: null,
        retentionDays: null,
        answerMode: 'manual',
        pilotInfo: null,
        closures: [],
        manualAnswers: { helicopters: false, mtowFrom: null },
        receiptInfo: null
      })

      expect(mockUpdate).toHaveBeenCalledWith({
        adminEmail: null,
        retentionDays: null,
        answerMode: null,
        pilotInfo: null,
        closures: null,
        manualAnswers: null,
        receiptInfo: null
      })
    })

    it('keeps the manual answers while one of them is on', async () => {
      await settings.saveSettings({ manualAnswers: { helicopters: false, mtowFrom: 5700 } })

      expect(mockUpdate).toHaveBeenCalledWith({ manualAnswers: { helicopters: false, mtowFrom: 5700 } })
    })

    it('keeps the runway types an admin answers for, also as the only manual answers', async () => {
      await settings.saveSettings({ manualAnswers: { helicopters: true, mtowFrom: null, runwayTypes: ['G'] } })
      expect(mockUpdate).toHaveBeenLastCalledWith({
        manualAnswers: { helicopters: true, mtowFrom: null, runwayTypes: ['G'] }
      })

      await settings.saveSettings({ manualAnswers: { helicopters: false, mtowFrom: null, runwayTypes: ['G'] } })
      expect(mockUpdate).toHaveBeenLastCalledWith({
        manualAnswers: { helicopters: false, mtowFrom: null, runwayTypes: ['G'] }
      })
    })

    it('removes the manual answers while all are off, runway types included', async () => {
      await settings.saveSettings({ manualAnswers: { helicopters: false, mtowFrom: null, runwayTypes: [] } })
      expect(mockUpdate).toHaveBeenLastCalledWith({ manualAnswers: null })
    })

    it('leaves the settings not given as they are, and writes nothing for none', async () => {
      await settings.saveSettings({ retentionDays: 30, unknown: 'x' })
      expect(mockUpdate).toHaveBeenLastCalledWith({ retentionDays: 30 })

      await settings.saveSettings({})
      expect(mockUpdate).toHaveBeenCalledTimes(1)
    })
  })
})
