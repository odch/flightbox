import {filterSpan, MAX_TIME_MS, toOrderKey} from './pagination';

const filterOf = (start: string | null, end: string | null) => ({
  date: {start, end},
  immatriculation: '',
  onlyWithoutAssociatedMovement: false,
});

describe('modules', () => {
  describe('movements', () => {
    describe('pagination', () => {
      describe('toOrderKey', () => {
        it('puts the creator before the time, newest first', () => {
          expect(toOrderKey('pilot@example.com', -1491912000000)).toEqual('pilot@example.com_8508087999999');
        });
      });

      // The newest time the list API accepts (functions/movements/domain/
      // listQuery.js): 13 digits, like the order keys.
      describe('MAX_TIME_MS', () => {
        it('is the largest time with 13 digits that the server accepts', () => {
          expect(MAX_TIME_MS).toEqual(8999999999999);
        });
      });

      // The date filter as a span of the list API (both bounds inclusive,
      // milliseconds): the whole local days in Zurich.
      describe('filterSpan', () => {
        it('spans one whole local day', () => {
          expect(filterSpan(filterOf('2017-04-11', '2017-04-11'))).toEqual({
            from: 1491861600000,
            to: 1491947999999,
          });
        });

        it('spans several days from the start of the first to the end of the last', () => {
          expect(filterSpan(filterOf('2017-04-11', '2017-04-13'))).toEqual({
            from: 1491861600000,
            to: 1492120799999,
          });
        });

        // Today such a filter gave an empty database range and an empty list;
        // the server would refuse to < from with a 400.
        it('is null when the start lies after the end', () => {
          expect(filterSpan(filterOf('2017-04-13', '2017-04-11'))).toBeNull();
        });

        it('starts at 0 for a period that begins before 1970', () => {
          expect(filterSpan(filterOf('1969-12-31', '1970-01-02'))).toEqual({
            from: 0,
            to: 169199999,
          });
        });

        it('is null for a period that ends before 1970', () => {
          expect(filterSpan(filterOf('1969-06-01', '1969-12-31'))).toBeNull();
        });

        it('ends at the server\'s newest time for a period that reaches beyond it', () => {
          expect(filterSpan(filterOf('2255-03-14', '2255-03-14'))).toEqual({
            from: 8999938800000,
            to: 8999999999999,
          });
        });

        it('is null for a period wholly after the server\'s newest time', () => {
          expect(filterSpan(filterOf('2255-03-15', '2255-06-01'))).toBeNull();
        });
      });
    });
  });
});
