'use strict'

const { toPilotView } = require('./pprPilotView')

const REQUEST = {
  key: '-NxAbC_12',
  status: 'approved',
  firstname: 'Anna',
  lastname: 'Muster',
  email: 'anna@example.com',
  phone: '+41 79 123 45 67',
  createdBy: 'anna@example.com',
  immatriculation: 'HBKOF',
  aircraftType: 'C172',
  aircraftCategory: 'Flugzeug',
  mtow: 1043,
  plannedDate: '2026-12-24',
  plannedTime: '14:00',
  flightType: 'private',
  runwayType: 'A',
  remarks: 'Besuch',
  reviewRemarks: 'Piste 05',
  reviewedBy: 'admin@example.com',
  reviewedAt: 2,
  createdAt: 1,
  negativeTimestamp: -1,
  language: 'de',
  statusTokens: { hash: 1 },
  manualAnswer: { reason: 'mtow', mtowFrom: 1000 }
}

describe('functions', () => {
  describe('ppr/domain/pprPilotView', () => {
    it('gives the flight and the answer, nothing about who answered or the status links', () => {
      expect(toPilotView(REQUEST)).toEqual({
        key: '-NxAbC_12',
        status: 'approved',
        immatriculation: 'HBKOF',
        aircraftType: 'C172',
        aircraftCategory: 'Flugzeug',
        mtow: 1043,
        plannedDate: '2026-12-24',
        plannedTime: '14:00',
        flightType: 'private',
        runwayType: 'A',
        remarks: 'Besuch',
        reviewRemarks: 'Piste 05',
        createdAt: 1,
        automatic: false,
        canWithdraw: false
      })
    })

    it('tells automatic answers and what the pilot can withdraw, and leaves missing fields out', () => {
      expect(toPilotView({ ...REQUEST, reviewedBy: 'automatic' }).automatic).toBe(true)
      const pending = toPilotView({ key: 'k', status: 'pending', immatriculation: 'HBKOF' })
      expect(pending).toEqual({
        key: 'k', status: 'pending', immatriculation: 'HBKOF', automatic: false, canWithdraw: true
      })
    })
  })
})
