const getRunwayChoices = require('./runwayChoices');

describe('util', () => {
  describe('getRunwayChoices', () => {
    it('offers one choice per runway type, with the names of its runways', () => {
      expect(getRunwayChoices([
        { name: '05', type: 'A' },
        { name: '23', type: 'A' },
        { name: '05R', type: 'G' },
        { name: '23L', type: 'G' },
      ])).toEqual([
        { type: 'A', runways: ['05', '23'] },
        { type: 'G', runways: ['05R', '23L'] },
      ]);
    });

    it('keeps the order of the runways', () => {
      expect(getRunwayChoices([
        { name: '05R', type: 'G' },
        { name: '05', type: 'A' },
        { name: '23L', type: 'G' },
        { name: '23', type: 'A' },
      ])).toEqual([
        { type: 'G', runways: ['05R', '23L'] },
        { type: 'A', runways: ['05', '23'] },
      ]);
    });

    it('offers nothing where all runways have the same type', () => {
      expect(getRunwayChoices([{ name: '06', type: 'G' }, { name: '24', type: 'G' }])).toEqual([]);
      expect(getRunwayChoices([{ name: '36', type: 'A' }])).toEqual([]);
    });

    it('offers nothing without runways', () => {
      expect(getRunwayChoices([])).toEqual([]);
      expect(getRunwayChoices(undefined)).toEqual([]);
    });
  });
});
