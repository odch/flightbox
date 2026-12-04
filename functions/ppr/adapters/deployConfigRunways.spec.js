'use strict'

const mockRunwayChoice = { choices: [{ type: 'A', runways: ['05', '23'] }, { type: 'G', runways: ['05R', '23L'] }], noRunwayIfHelicopter: true }
jest.mock('../deployConfig', () => ({ pprRunwayChoice: jest.fn(() => mockRunwayChoice) }))

const { pprRunwayChoice } = require('../deployConfig')
const { getRunwayChoice } = require('./deployConfigRunways')

describe('deployConfigRunways', () => {
  it('has the runway choice of the deploy config, read for each request', () => {
    expect(getRunwayChoice()).toBe(mockRunwayChoice)
    expect(getRunwayChoice()).toBe(mockRunwayChoice)
    expect(pprRunwayChoice).toHaveBeenCalledTimes(2)
  })
})
