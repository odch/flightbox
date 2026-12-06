'use strict'

const { RUNWAY_TYPE_LABELS, runwayLabel, runwaySurface } = require('./runwayLabels')
const de = require('../../../src/locales/de.json')
const en = require('../../../src/locales/en.json')

const CHOICES = [{ type: 'A', runways: ['05', '23'] }, { type: 'G', runways: ['05R', '23L'] }]

describe('PPR runway labels', () => {
  it('matches the runway types of the client locales', () => {
    expect(RUNWAY_TYPE_LABELS.de).toEqual(de.ppr.runwayTypes)
    expect(RUNWAY_TYPE_LABELS.en).toEqual(en.ppr.runwayTypes)
  })

  it('names the type with the runways of its choice, in the language of the email', () => {
    expect(runwayLabel('A', CHOICES)).toBe('Hartbelag (05/23)')
    expect(runwayLabel('G', CHOICES)).toBe('Gras (05R/23L)')
    expect(runwayLabel('A', CHOICES, true)).toBe('Paved (05/23)')
    expect(runwayLabel('G', CHOICES, true)).toBe('Grass (05R/23L)')
  })

  it('names the type alone when no choice has it', () => {
    expect(runwayLabel('G', [])).toBe('Gras')
    expect(runwayLabel('G', undefined, true)).toBe('Grass')
    expect(runwayLabel('G', [CHOICES[0]])).toBe('Gras')
  })

  it('names the type without its runways', () => {
    expect(runwaySurface('A')).toBe('Hartbelag')
    expect(runwaySurface('G', true)).toBe('Grass')
  })

  it.each(['C', 'constructor', '__proto__', 'toString'])('shows the unknown type %p as it is', runwayType => {
    expect(runwayLabel(runwayType, [])).toBe(runwayType)
    expect(runwayLabel(runwayType, [], true)).toBe(runwayType)
    expect(runwaySurface(runwayType)).toBe(runwayType)
  })
})
