// InvoicesReport imports pdfmake and firebase; set __CONF__ before module load.
// Use jest.resetModules() + require() pattern.

describe('util', () => {
  describe('InvoicesReport', () => {
    let InvoicesReport;
    let firebase;
    let pdfMake;

    beforeEach(() => {
      global.__CONF__ = {
        aerodrome: {
          ICAO: 'LSZT',
          runways: [
            {name: '10', type: 'A'},
            {name: '28', type: 'A'},
          ],
        },
        enabledFlightTypes: {0: 'private', 1: 'instruction'},
        memberManagement: false,
      };

      jest.resetModules();
      jest.mock('./firebase');
      jest.mock('../modules/reports/remote');
      jest.mock('pdfmake/build/pdfmake', () => ({
        createPdf: jest.fn(() => ({getBase64: jest.fn()})),
      }));
      jest.mock('pdfmake/build/vfs_fonts', () => ({}));

      firebase = require('./firebase').default;
      pdfMake = require('pdfmake/build/pdfmake');
      InvoicesReport = require('./InvoicesReport').default;
    });

    // Helper: build a Firebase snapshot record from a local-format arrival.
    // firebaseToLocal converts dateTime (UTC ISO) -> local date/time.
    function makeArrivalRecord(arrival) {
      const dateTime = new Date(`${arrival.date}T${arrival.time}:00`).toISOString();
      return {
        key: arrival.key || 'key-abc1',
        val: () => ({
          dateTime,
          immatriculation: arrival.immatriculation || 'HB-KOF',
          mtow: arrival.mtow || 750,
          flightType: arrival.flightType || 'private',
          aircraftCategory: arrival.aircraftCategory || 'Flugzeug',
          firstname: arrival.firstname || 'Max',
          lastname: arrival.lastname || 'Muster',
          email: arrival.email || 'max@example.com',
          feeTotalNet: arrival.feeTotalNet,
          feeVat: arrival.feeVat,
          feeRoundingDifference: arrival.feeRoundingDifference,
          feeTotalGross: arrival.feeTotalGross,
          landingFeeTotal: arrival.landingFeeTotal,
          paymentMethod: arrival.paymentMethod,
        }),
      };
    }

    function makeArrivalsSnapshot(arrivals) {
      const records = arrivals.map(makeArrivalRecord);
      return {forEach: (fn) => records.forEach(fn)};
    }

    function makeReport(year = 2023, month = 6, options = {}) {
      return new InvoicesReport(year, month, options);
    }

    describe('groupArrivalsByRecipient', () => {
      it('groups a __proto__ invoice recipient without corrupting the report', () => {
        const report = makeReport();
        const arrivals = [
          { paymentMethod: { method: 'invoice', invoiceRecipientName: '__proto__' } },
          { paymentMethod: { method: 'invoice', invoiceRecipientName: '__proto__' } },
        ];

        const grouped = report.groupArrivalsByRecipient(arrivals);

        expect(Object.keys(grouped)).toContain('__proto__');
        expect(grouped['__proto__']).toHaveLength(2);
      });
    });

    describe('constructor', () => {
      it('stores year and month', () => {
        const report = makeReport(2023, 6);
        expect(report.year).toBe(2023);
        expect(report.month).toBe(6);
      });

      // The server picks the Zurich calendar month from year and month; a
      // date range of the browser would suggest otherwise.
      it('keeps no date range of its own', () => {
        const report = makeReport(2023, 2);
        expect(report).not.toHaveProperty('startDate');
        expect(report).not.toHaveProperty('endDate');
      });

      it.each([[2023, 3], [2023, 10], [2024, 2]])('reads the arrivals of %i-%i by year and month', async (year, month) => {
        const {loadInvoiceArrivals} = require('../modules/reports/remote');
        loadInvoiceArrivals.mockResolvedValue([]);
        require('./firebase').getIdToken.mockResolvedValue('id-token');

        await makeReport(year, month).readArrivals();

        expect(loadInvoiceArrivals.mock.calls).toEqual([[year, month, 'id-token']]);
      });
    });

    describe('getMonthLabel', () => {
      it('returns a string containing the year', () => {
        const report = makeReport(2023, 6);
        const label = report.getMonthLabel();
        expect(label).toContain('2023');
      });

      it('returns June label in German', () => {
        const report = makeReport(2023, 6);
        const label = report.getMonthLabel();
        expect(label).toContain('Juni');
      });

      it('returns January label in German', () => {
        const report = makeReport(2023, 1);
        const label = report.getMonthLabel();
        expect(label).toContain('Januar');
      });
    });

    describe('filterArrivals', () => {
      it('includes arrivals with paymentMethod and non-pending status', () => {
        const report = makeReport(2023, 6);
        const snapshot = makeArrivalsSnapshot([
          {
            date: '2023-06-01', time: '10:00',
            paymentMethod: {method: 'invoice', status: 'paid', invoiceRecipientName: 'TestCo'},
          },
        ]);
        expect(report.filterArrivals(snapshot)).toHaveLength(1);
      });

      it('excludes arrivals with status === pending', () => {
        const report = makeReport(2023, 6);
        const snapshot = makeArrivalsSnapshot([
          {
            date: '2023-06-01', time: '10:00',
            paymentMethod: {method: 'invoice', status: 'pending'},
          },
        ]);
        expect(report.filterArrivals(snapshot)).toHaveLength(0);
      });

      it('excludes arrivals without paymentMethod', () => {
        const report = makeReport(2023, 6);
        const snapshot = makeArrivalsSnapshot([
          {date: '2023-06-01', time: '10:00'},
        ]);
        expect(report.filterArrivals(snapshot)).toHaveLength(0);
      });

      it('handles empty snapshot', () => {
        const report = makeReport(2023, 6);
        const snapshot = {forEach: () => {}};
        expect(report.filterArrivals(snapshot)).toHaveLength(0);
      });

      it('includes multiple valid arrivals', () => {
        const report = makeReport(2023, 6);
        const snapshot = makeArrivalsSnapshot([
          {
            date: '2023-06-01', time: '10:00',
            paymentMethod: {method: 'invoice', status: 'paid', invoiceRecipientName: 'A'},
          },
          {
            date: '2023-06-02', time: '11:00',
            paymentMethod: {method: 'checkout', status: 'paid'},
          },
        ]);
        expect(report.filterArrivals(snapshot)).toHaveLength(2);
      });

      it('keeps the key of each arrival, which its reference number is made from', () => {
        const report = makeReport(2023, 6);
        const snapshot = makeArrivalsSnapshot([
          {
            key: '-KG7OujLL5ti7yrhmwr7',
            date: '2023-06-01', time: '10:00',
            paymentMethod: {method: 'cash', status: 'paid'},
          },
        ]);
        const [arrival] = report.filterArrivals(snapshot);
        expect(arrival.key).toBe('-KG7OujLL5ti7yrhmwr7');
        expect(report.referenceNumber(arrival)).toBe('MWR7');
      });
    });

    describe('referenceNumber', () => {
      it('is the one the pilot got, from the last characters of the key', () => {
        expect(makeReport().referenceNumber({key: '-KG7OujLL5ti7yrhmwr7'})).toBe('MWR7');
      });

      it('is empty without a key', () => {
        expect(makeReport().referenceNumber({})).toBe('');
      });
    });

    describe('groupArrivalsByRecipient', () => {
      it('groups invoice arrivals by invoiceRecipientName', () => {
        const report = makeReport(2023, 6);
        const localArrivals = [
          {
            date: '2023-06-01', time: '10:00',
            paymentMethod: {method: 'invoice', invoiceRecipientName: 'Company A'},
          },
          {
            date: '2023-06-02', time: '11:00',
            paymentMethod: {method: 'invoice', invoiceRecipientName: 'Company A'},
          },
          {
            date: '2023-06-03', time: '12:00',
            paymentMethod: {method: 'invoice', invoiceRecipientName: 'Company B'},
          },
        ];
        const groups = report.groupArrivalsByRecipient(localArrivals);
        expect(groups['Company A']).toHaveLength(2);
        expect(groups['Company B']).toHaveLength(1);
      });

      it('groups checkout arrivals under CHECKOUT_RECIPIENT_NAME', () => {
        const report = makeReport(2023, 6);
        const localArrivals = [{
          paymentMethod: {method: 'checkout'},
        }];
        const groups = report.groupArrivalsByRecipient(localArrivals);
        const keys = Object.keys(groups);
        expect(keys).toHaveLength(1);
        // The key is the i18n online payments label (Online-Zahlungen)
        expect(keys[0]).toBe('Online-Zahlungen');
        expect(groups[keys[0]]).toHaveLength(1);
      });

      it('groups cash arrivals under CASH_RECIPIENT_NAME', () => {
        const report = makeReport(2023, 6);
        const localArrivals = [{
          paymentMethod: {method: 'cash'},
        }];
        const groups = report.groupArrivalsByRecipient(localArrivals);
        const keys = Object.keys(groups);
        expect(keys).toHaveLength(1);
        expect(keys[0]).toBe('Bar-Zahlungen');
        expect(groups[keys[0]]).toHaveLength(1);
      });

      it('ignores arrivals with unsupported payment method', () => {
        const report = makeReport(2023, 6);
        const localArrivals = [{
          paymentMethod: {method: 'twint_external'},
        }];
        const groups = report.groupArrivalsByRecipient(localArrivals);
        expect(Object.keys(groups)).toHaveLength(0);
      });

      it('handles empty arrivals array', () => {
        const report = makeReport(2023, 6);
        expect(report.groupArrivalsByRecipient([])).toEqual({});
      });
    });

    describe('groupCustomsDeclarationsByRecipient', () => {
      it('groups by invoiceRecipientName', () => {
        const report = makeReport(2023, 6);
        const declarations = [
          {invoiceRecipientName: 'Company A', date: '2023-06-01'},
          {invoiceRecipientName: 'Company A', date: '2023-06-02'},
          {invoiceRecipientName: 'Company B', date: '2023-06-03'},
        ];
        const groups = report.groupCustomsDeclarationsByRecipient(declarations);
        expect(groups['Company A']).toHaveLength(2);
        expect(groups['Company B']).toHaveLength(1);
      });

      it('handles empty declarations array', () => {
        const report = makeReport(2023, 6);
        expect(report.groupCustomsDeclarationsByRecipient([])).toEqual({});
      });
    });

    describe('addLandingFeesTable', () => {
      it('does not push to content when arrivals is empty', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        report.addLandingFeesTable('Test', [], content);
        expect(content).toHaveLength(0);
      });

      it('does not push to content when arrivals is undefined', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        report.addLandingFeesTable('Test', undefined, content);
        expect(content).toHaveLength(0);
      });

      it('pushes subheader and table when arrivals present with feeTotalGross', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        const arrivals = [{
          date: '2023-06-01',
          time: '10:00',
          immatriculation: 'HB-KOF',
          mtow: 750,
          firstname: 'Max',
          lastname: 'Muster',
          email: 'max@example.com',
          flightType: 'private',
          feeTotalNet: 14.50,
          feeVat: 1.20,
          feeRoundingDifference: 0.30,
          feeTotalGross: 16.00,
        }];
        report.addLandingFeesTable('Test', arrivals, content);
        expect(content).toHaveLength(2);
        expect(content[0].style).toBe('subHeader');
        expect(content[1]).toHaveProperty('table');
      });

      it('uses landingFeeTotal as fallback when feeTotalGross is not a number', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        const arrivals = [{
          date: '2023-06-01',
          time: '10:00',
          immatriculation: 'HB-KOF',
          mtow: 750,
          firstname: 'Max',
          lastname: 'Muster',
          email: 'max@example.com',
          flightType: 'private',
          landingFeeTotal: 20.00,
          // feeTotalGross intentionally absent
        }];
        report.addLandingFeesTable('Test', arrivals, content);
        expect(content).toHaveLength(2);
        // Table: header row + 1 data row + 1 sum row
        expect(content[1].table.body).toHaveLength(3);
      });

      it('table has 13 columns (header row)', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        const arrivals = [{
          date: '2023-06-01', time: '10:00',
          immatriculation: 'HB-KOF', mtow: 750,
          firstname: 'Max', lastname: 'Muster', email: 'max@example.com',
          flightType: 'private',
          feeTotalNet: 10, feeVat: 1, feeRoundingDifference: 0, feeTotalGross: 11,
        }];
        report.addLandingFeesTable('Test', arrivals, content);
        const headerRow = content[1].table.body[0];
        expect(headerRow).toHaveLength(13);
      });

      it('shows the reference number between the flight type and the amounts', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        const arrivals = [{
          key: '-KG7OujLL5ti7yrhmwr7',
          date: '2023-06-01', time: '10:00',
          immatriculation: 'HB-KOF', mtow: 750,
          firstname: 'Max', lastname: 'Muster', email: 'max@example.com',
          flightType: 'private',
          feeTotalNet: 10, feeVat: 1, feeRoundingDifference: 0, feeTotalGross: 11,
        }];
        report.addLandingFeesTable('Test', arrivals, content);
        const [headerRow, dataRow, sumRow] = content[1].table.body;

        expect(headerRow.slice(7, 10).map(cell => cell.text)).toEqual(['Flugtyp', 'Ref.-Nr.', 'Subtotal']);
        expect(headerRow[8].noWrap).toBe(true);
        expect(dataRow[8]).toBe('MWR7');
        expect(dataRow[9].text).toBe('10.00');
        // The sums stay below the amounts
        expect(sumRow).toHaveLength(13);
        expect(sumRow[0].colSpan).toBe(9);
        expect(sumRow[9].text).toBe('10.00');
      });

      it('accumulates sums from multiple arrivals', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        const arrivals = [
          {
            date: '2023-06-01', time: '10:00',
            immatriculation: 'HB-KOF', mtow: 750,
            firstname: 'Max', lastname: 'Muster', email: 'max@example.com',
            flightType: 'private',
            feeTotalNet: 10, feeVat: 1, feeRoundingDifference: 0, feeTotalGross: 11,
          },
          {
            date: '2023-06-02', time: '11:00',
            immatriculation: 'HB-ZZZ', mtow: 750,
            firstname: 'Jane', lastname: 'Doe', email: 'jane@example.com',
            flightType: 'private',
            feeTotalNet: 20, feeVat: 2, feeRoundingDifference: 0, feeTotalGross: 22,
          },
        ];
        report.addLandingFeesTable('Test', arrivals, content);
        const table = content[1].table.body;
        // header + 2 data rows + 1 sum row
        expect(table).toHaveLength(4);
        // Sum row total gross = 11 + 22 = 33
        const sumRow = table[3];
        expect(sumRow[12].text).toBe('33.00');
      });
    });

    describe('addCustomsFeesTable', () => {
      it('does not push to content when no relevant declarations', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        report.addCustomsFeesTable('Test', [], content, false);
        expect(content).toHaveLength(0);
      });

      it('does not push to content when declarations is undefined', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        report.addCustomsFeesTable('Test', undefined, content, false);
        expect(content).toHaveLength(0);
      });

      it('filters out cancelled=true entries when cancelled=false', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        const declarations = [
          {
            date: '2023-06-01', registration: 'HB-KOF', email: 'a@b.com',
            direction: 'arrival',
            fee: {totalNet: 10, vat: 1, roundingDifference: 0, totalGrossRounded: 11},
            cancelled: true,
          },
          {
            date: '2023-06-02', registration: 'HB-KOF', email: 'a@b.com',
            direction: 'arrival',
            fee: {totalNet: 10, vat: 1, roundingDifference: 0, totalGrossRounded: 11},
          },
        ];
        report.addCustomsFeesTable('Test', declarations, content, false);
        expect(content).toHaveLength(2); // only the non-cancelled one processed
        const tableBody = content[1].table.body;
        // header + 1 data row + 1 sum row
        expect(tableBody).toHaveLength(3);
      });

      it('filters out non-cancelled entries when cancelled=true', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        const declarations = [
          {
            date: '2023-06-01', registration: 'HB-KOF', email: 'a@b.com',
            direction: 'arrival',
            fee: {totalNet: 10, vat: 1, roundingDifference: 0, totalGrossRounded: 11},
            cancelled: true,
          },
          {
            date: '2023-06-02', registration: 'HB-KOF', email: 'a@b.com',
            direction: 'arrival',
            fee: {totalNet: 10, vat: 1, roundingDifference: 0, totalGrossRounded: 11},
          },
        ];
        report.addCustomsFeesTable('Test', declarations, content, true);
        expect(content).toHaveLength(2);
        const tableBody = content[1].table.body;
        expect(tableBody).toHaveLength(3);
      });

      it('uses cancelled subheader text when cancelled=true', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        const declarations = [{
          date: '2023-06-01', registration: 'HB-KOF', email: 'a@b.com',
          direction: 'arrival',
          fee: {totalNet: 10, vat: 1, roundingDifference: 0, totalGrossRounded: 11},
          cancelled: true,
        }];
        report.addCustomsFeesTable('Test', declarations, content, true);
        expect(content[0].text).toContain('ANNULLIERT');
      });

      it('uses normal subheader text when cancelled=false', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        const declarations = [{
          date: '2023-06-01', registration: 'HB-KOF', email: 'a@b.com',
          direction: 'arrival',
          fee: {totalNet: 10, vat: 1, roundingDifference: 0, totalGrossRounded: 11},
        }];
        report.addCustomsFeesTable('Test', declarations, content, false);
        expect(content[0].text).not.toContain('ANNULLIERT');
      });

      it('handles object-style fee with all sub-fields', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        const declarations = [{
          date: '2023-06-01',
          registration: 'HB-KOF',
          email: 'max@example.com',
          direction: 'arrival',
          fee: {totalNet: 10, vat: 1.1, roundingDifference: -0.1, totalGrossRounded: 11},
        }];
        report.addCustomsFeesTable('Test', declarations, content, false);
        expect(content).toHaveLength(2);
        expect(content[1]).toHaveProperty('table');
      });

      it('handles numeric fee as fallback (transition month)', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        const declarations = [{
          date: '2023-06-01',
          registration: 'HB-KOF',
          email: 'max@example.com',
          direction: 'departure',
          fee: 15,
        }];
        report.addCustomsFeesTable('Test', declarations, content, false);
        expect(content).toHaveLength(2);
      });

      it('sets direction label to Ausflug for departure', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        const declarations = [{
          date: '2023-06-01', registration: 'HB-KOF', email: 'max@example.com',
          direction: 'departure',
          fee: {totalNet: 10, vat: 1, roundingDifference: 0, totalGrossRounded: 11},
        }];
        report.addCustomsFeesTable('Test', declarations, content, false);
        const tableBody = content[1].table.body;
        const dataRow = tableBody[1];
        // direction is a plain string (i18n output, not an object with .text)
        expect(dataRow[3]).toBe('Ausflug');
      });

      it('sets direction label to Einflug for arrival', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        const declarations = [{
          date: '2023-06-01', registration: 'HB-KOF', email: 'max@example.com',
          direction: 'arrival',
          fee: {totalNet: 10, vat: 1, roundingDifference: 0, totalGrossRounded: 11},
        }];
        report.addCustomsFeesTable('Test', declarations, content, false);
        const tableBody = content[1].table.body;
        const dataRow = tableBody[1];
        expect(dataRow[3]).toBe('Einflug');
      });

      it('table has 8 columns (header row)', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        const declarations = [{
          date: '2023-06-01', registration: 'HB-KOF', email: 'max@example.com',
          direction: 'arrival',
          fee: {totalNet: 10, vat: 1, roundingDifference: 0, totalGrossRounded: 11},
        }];
        report.addCustomsFeesTable('Test', declarations, content, false);
        const headerRow = content[1].table.body[0];
        expect(headerRow).toHaveLength(8);
      });

      it('accumulates sums from multiple declarations', () => {
        const report = makeReport(2023, 6);
        const content: any[] = [];
        const declarations = [
          {
            date: '2023-06-01', registration: 'HB-KOF', email: 'a@b.com',
            direction: 'arrival',
            fee: {totalNet: 10, vat: 1, roundingDifference: 0, totalGrossRounded: 11},
          },
          {
            date: '2023-06-02', registration: 'HB-ZZZ', email: 'c@d.com',
            direction: 'departure',
            fee: {totalNet: 20, vat: 2, roundingDifference: 0, totalGrossRounded: 22},
          },
        ];
        report.addCustomsFeesTable('Test', declarations, content, false);
        const table = content[1].table.body;
        // header + 2 data rows + 1 sum row
        expect(table).toHaveLength(4);
        const sumRow = table[3];
        expect(sumRow[7].text).toBe('33.00');
      });
    });

    describe('buildContent', () => {
      it('pushes a single noRecipients item when no arrivals and no customs', () => {
        const report = makeReport(2023, 6);
        const arrivalsSnapshot = {forEach: () => {}};
        const content = report.buildContent(arrivalsSnapshot, [], []);
        // Single item pushed for the "no recipients" case
        expect(content).toHaveLength(1);
        // The item is whatever i18n.t returns (string or translated object)
        expect(content[0]).toBeDefined();
      });

      it('shows the reference number of each arrival, from its key', () => {
        const report = makeReport(2023, 6);
        const arrivalsSnapshot = makeArrivalsSnapshot([
          {
            key: '-KG7OujLL5ti7yrhmwr7',
            date: '2023-06-01', time: '10:00',
            feeTotalNet: 10, feeVat: 1, feeRoundingDifference: 0, feeTotalGross: 11,
            paymentMethod: {method: 'cash', status: 'paid'},
          },
        ]);
        const content = report.buildContent(arrivalsSnapshot, [], []);
        const table = content.find(item => item && item.table);
        expect(table.table.body[1][8]).toBe('MWR7');
      });

      it('creates a section header for each recipient', () => {
        const report = makeReport(2023, 6);
        const arrivalsSnapshot = makeArrivalsSnapshot([
          {
            date: '2023-06-01', time: '10:00',
            immatriculation: 'HB-KOF', mtow: 750, flightType: 'private',
            firstname: 'Max', lastname: 'Muster', email: 'max@example.com',
            feeTotalNet: 14.50, feeVat: 1.20, feeRoundingDifference: 0.30, feeTotalGross: 16.00,
            paymentMethod: {method: 'invoice', status: 'paid', invoiceRecipientName: 'Company A'},
          },
        ]);
        const content = report.buildContent(arrivalsSnapshot, [], []);
        const headers = content.filter(item => item && item.style === 'header');
        // Company A + Online-Zahlungen (checkout) header should exist even with empty data
        expect(headers.length).toBeGreaterThan(0);
      });

      it('places CHECKOUT_RECIPIENT_NAME first regardless of alphabetical order', () => {
        const report = makeReport(2023, 6);
        const arrivalsSnapshot = makeArrivalsSnapshot([
          {
            date: '2023-06-01', time: '10:00',
            immatriculation: 'HB-KOF', mtow: 750, flightType: 'private',
            firstname: 'Max', lastname: 'Muster', email: 'max@example.com',
            feeTotalNet: 10, feeVat: 1, feeRoundingDifference: 0, feeTotalGross: 11,
            paymentMethod: {method: 'invoice', status: 'paid', invoiceRecipientName: 'ZZZ Company'},
          },
          {
            date: '2023-06-02', time: '11:00',
            immatriculation: 'HB-ZZZ', mtow: 750, flightType: 'private',
            firstname: 'Jane', lastname: 'Doe', email: 'jane@example.com',
            feeTotalNet: 10, feeVat: 1, feeRoundingDifference: 0, feeTotalGross: 11,
            paymentMethod: {method: 'checkout', status: 'paid'},
          },
        ]);
        const content = report.buildContent(arrivalsSnapshot, [], []);
        const firstHeader = content[0];
        expect(firstHeader.text).toContain('Online-Zahlungen');
      });

      it('places CASH_RECIPIENT_NAME after Online-Zahlungen and before alphabetical recipients', () => {
        const report = makeReport(2023, 6);
        const arrivalsSnapshot = makeArrivalsSnapshot([
          {
            date: '2023-06-01', time: '10:00',
            immatriculation: 'HB-AAA', mtow: 750, flightType: 'private',
            firstname: 'A', lastname: 'A', email: 'a@example.com',
            feeTotalNet: 10, feeVat: 1, feeRoundingDifference: 0, feeTotalGross: 11,
            paymentMethod: {method: 'invoice', status: 'paid', invoiceRecipientName: 'AAA Company'},
          },
          {
            date: '2023-06-02', time: '11:00',
            immatriculation: 'HB-CASH', mtow: 750, flightType: 'private',
            firstname: 'C', lastname: 'C', email: 'c@example.com',
            feeTotalNet: 10, feeVat: 1, feeRoundingDifference: 0, feeTotalGross: 11,
            paymentMethod: {method: 'cash'},
          },
        ]);
        const content = report.buildContent(arrivalsSnapshot, [], []);
        const headers = content.filter(item => item && item.style === 'header');
        expect(headers[0].text).toContain('Online-Zahlungen');
        expect(headers[1].text).toContain('Bar-Zahlungen');
        expect(headers[2].text).toContain('AAA Company');
      });

      it('omits Bar-Zahlungen header when there are no cash arrivals', () => {
        const report = makeReport(2023, 6);
        const arrivalsSnapshot = makeArrivalsSnapshot([
          {
            date: '2023-06-01', time: '10:00',
            immatriculation: 'HB-AAA', mtow: 750, flightType: 'private',
            firstname: 'A', lastname: 'A', email: 'a@example.com',
            feeTotalNet: 10, feeVat: 1, feeRoundingDifference: 0, feeTotalGross: 11,
            paymentMethod: {method: 'invoice', status: 'paid', invoiceRecipientName: 'AAA Company'},
          },
        ]);
        const content = report.buildContent(arrivalsSnapshot, [], []);
        const headers = content.filter(item => item && item.style === 'header');
        expect(headers.some(h => h.text && h.text.toString().includes('Bar-Zahlungen'))).toBe(false);
      });

      it('adds pageBreak=before for recipients after the first', () => {
        const report = makeReport(2023, 6);
        const arrivalsSnapshot = makeArrivalsSnapshot([
          {
            date: '2023-06-01', time: '10:00',
            immatriculation: 'HB-KOF', mtow: 750, flightType: 'private',
            firstname: 'Max', lastname: 'Muster', email: 'max@example.com',
            feeTotalNet: 10, feeVat: 1, feeRoundingDifference: 0, feeTotalGross: 11,
            paymentMethod: {method: 'invoice', status: 'paid', invoiceRecipientName: 'Company A'},
          },
          {
            date: '2023-06-02', time: '10:00',
            immatriculation: 'HB-ZZZ', mtow: 750, flightType: 'private',
            firstname: 'Jane', lastname: 'Doe', email: 'jane@example.com',
            feeTotalNet: 10, feeVat: 1, feeRoundingDifference: 0, feeTotalGross: 11,
            paymentMethod: {method: 'invoice', status: 'paid', invoiceRecipientName: 'Company B'},
          },
        ]);
        const content = report.buildContent(arrivalsSnapshot, [], []);
        const headersWithPageBreak = content.filter(
          item => item && item.style === 'header' && item.pageBreak === 'before'
        );
        expect(headersWithPageBreak.length).toBeGreaterThan(0);
      });

      it('first recipient header has no pageBreak', () => {
        const report = makeReport(2023, 6);
        const arrivalsSnapshot = makeArrivalsSnapshot([
          {
            date: '2023-06-01', time: '10:00',
            immatriculation: 'HB-KOF', mtow: 750, flightType: 'private',
            firstname: 'Max', lastname: 'Muster', email: 'max@example.com',
            feeTotalNet: 10, feeVat: 1, feeRoundingDifference: 0, feeTotalGross: 11,
            paymentMethod: {method: 'invoice', status: 'paid', invoiceRecipientName: 'Company A'},
          },
        ]);
        const content = report.buildContent(arrivalsSnapshot, [], []);
        const firstHeader = content[0];
        expect(firstHeader.pageBreak).toBeUndefined();
      });

      it('includes customs declarations in content', () => {
        const report = makeReport(2023, 6);
        const arrivalsSnapshot = {forEach: () => {}};
        const customsInvoices = [
          {
            invoiceRecipientName: 'Customs Co',
            date: '2023-06-01',
            registration: 'HB-KOF',
            email: 'a@b.com',
            direction: 'arrival',
            fee: {totalNet: 10, vat: 1, roundingDifference: 0, totalGrossRounded: 11},
          },
        ];
        const content = report.buildContent(arrivalsSnapshot, customsInvoices, []);
        expect(content.length).toBeGreaterThan(1);
      });

      it('includes cancelled customs declarations in separate table', () => {
        const report = makeReport(2023, 6);
        const arrivalsSnapshot = {forEach: () => {}};
        const customsInvoices = [
          {
            invoiceRecipientName: 'Customs Co',
            date: '2023-06-01',
            registration: 'HB-KOF',
            email: 'a@b.com',
            direction: 'arrival',
            fee: {totalNet: 10, vat: 1, roundingDifference: 0, totalGrossRounded: 11},
            cancelled: true,
          },
        ];
        const content = report.buildContent(arrivalsSnapshot, customsInvoices, []);
        const cancelledHeaders = content.filter(
          item => item && item.text && item.text.toString().includes('ANNULLIERT')
        );
        expect(cancelledHeaders.length).toBeGreaterThan(0);
      });

      it('adds checkout customs to CHECKOUT_RECIPIENT_NAME section', () => {
        const report = makeReport(2023, 6);
        const arrivalsSnapshot = {forEach: () => {}};
        const customsCheckouts = [
          {
            date: '2023-06-01',
            registration: 'HB-KOF',
            email: 'a@b.com',
            direction: 'arrival',
            fee: {totalNet: 10, vat: 1, roundingDifference: 0, totalGrossRounded: 11},
          },
        ];
        const content = report.buildContent(arrivalsSnapshot, [], customsCheckouts);
        // Should have content from the Online-Zahlungen section
        expect(content.length).toBeGreaterThan(1);
        const firstHeader = content[0];
        expect(firstHeader.text).toContain('Online-Zahlungen');
      });
    });

    describe('build', () => {
      it('calls pdfMake.createPdf and returns the pdf object', () => {
        const fakePdf = {getBase64: jest.fn()};
        pdfMake.createPdf.mockReturnValue(fakePdf);

        const report = makeReport(2023, 6);
        const arrivals = [];

        expect(report.build(arrivals, [], [])).toBe(fakePdf);
        expect(pdfMake.createPdf).toHaveBeenCalledTimes(1);
      });

      it('creates PDF with landscape page orientation', () => {
        const report = makeReport(2023, 6);

        report.build([], [], []);

        const docDefinition = pdfMake.createPdf.mock.calls[0][0];
        expect(docDefinition.pageOrientation).toBe('landscape');
      });
    });

    describe('readArrivals', () => {
      it('reads the invoice arrivals of the month through the API with the ID token', async () => {
        const records = [makeArrivalRecord({date: '2023-06-01', time: '10:00', paymentMethod: {method: 'cash'}})];
        const {loadInvoiceArrivals} = require('../modules/reports/remote');
        loadInvoiceArrivals.mockResolvedValue(records);
        require('./firebase').getIdToken.mockResolvedValue('id-token');

        const report = makeReport(2023, 6);

        await expect(report.readArrivals()).resolves.toBe(records);
        expect(loadInvoiceArrivals.mock.calls).toEqual([[2023, 6, 'id-token']]);
      });
    });

    describe('fetchCustomsData', () => {
      it('returns parsed JSON on successful response', async () => {
        // Mock getIdToken
        const firebaseModule = require('./firebase');
        firebaseModule.getIdToken = jest.fn().mockResolvedValue('test-token');

        // Mock global fetch
        global.fetch = jest.fn().mockResolvedValue({
          ok: true,
          json: async () => [{invoiceRecipientName: 'TestCo'}],
        });

        global.__FIREBASE_PROJECT_ID__ = 'test-project';

        const report = makeReport(2023, 6);
        const result = await report.fetchCustomsData('invoices');
        expect(result).toEqual([{invoiceRecipientName: 'TestCo'}]);
      });

      it('throws on non-ok response', async () => {
        const firebaseModule = require('./firebase');
        firebaseModule.getIdToken = jest.fn().mockResolvedValue('test-token');

        global.fetch = jest.fn().mockResolvedValue({
          ok: false,
          status: 403,
        });

        global.__FIREBASE_PROJECT_ID__ = 'test-project';

        const report = makeReport(2023, 6);
        await expect(report.fetchCustomsData('invoices')).rejects.toThrow('Failed to fetch customs invoices');
      });

      // The arrivals and the customs data are read at once: with a refusal of
      // both as the same error, the form tells the admin-only refusal
      // whichever rejects first
      it('rejects a refusal as an API error with the status and no reason', async () => {
        const {AppApiError} = require('./appApi');
        require('./firebase').getIdToken = jest.fn().mockResolvedValue('test-token');
        global.fetch = jest.fn().mockResolvedValue({ok: false, status: 403, text: async () => 'Forbidden'});
        global.__FIREBASE_PROJECT_ID__ = 'test-project';
        const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);

        try {
          const rejection = await makeReport(2023, 6).fetchCustomsData('invoices').catch(e => e);

          expect(rejection).toBeInstanceOf(AppApiError);
          expect(rejection.message).toBe('Failed to fetch customs invoices: 403');
          expect(rejection.status).toBe(403);
          expect(rejection.reason).toBeNull();
          expect(log).not.toHaveBeenCalled();
        } finally {
          log.mockRestore();
        }
      });

      it('rejects a failure of the checkouts with its status', async () => {
        const {AppApiError} = require('./appApi');
        require('./firebase').getIdToken = jest.fn().mockResolvedValue('test-token');
        global.fetch = jest.fn().mockResolvedValue({ok: false, status: 500});
        global.__FIREBASE_PROJECT_ID__ = 'test-project';
        const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);

        try {
          const rejection = await makeReport(2023, 6).fetchCustomsData('checkouts').catch(e => e);

          expect(rejection).toBeInstanceOf(AppApiError);
          expect(rejection.message).toBe('Failed to fetch customs checkouts: 500');
          expect(rejection.status).toBe(500);
          expect(rejection.reason).toBeNull();
          expect(log).not.toHaveBeenCalled();
        } finally {
          log.mockRestore();
        }
      });

      it('asks the customs route of the month with the ID token', async () => {
        require('./firebase').getIdToken = jest.fn().mockResolvedValue('test-token');
        global.fetch = jest.fn().mockResolvedValue({ok: true, json: async () => []});
        global.__FIREBASE_PROJECT_ID__ = 'test-project';

        await makeReport(2023, 6).fetchCustomsData('checkouts');

        expect((global.fetch as jest.Mock).mock.calls).toEqual([[
          'https://europe-west1-test-project.cloudfunctions.net/api/customs/checkouts?year=2023&month=6',
          {headers: {Authorization: 'Bearer test-token'}},
        ]]);
      });
    });

    describe('readCustomsDeclarationsInvoices', () => {
      it('calls fetchCustomsData with invoices endpoint', async () => {
        const report = makeReport(2023, 6);
        report.fetchCustomsData = jest.fn().mockResolvedValue([]);
        await report.readCustomsDeclarationsInvoices();
        expect(report.fetchCustomsData).toHaveBeenCalledWith('invoices');
      });
    });

    describe('readCustomsDeclarationsCheckouts', () => {
      it('calls fetchCustomsData with checkouts endpoint', async () => {
        const report = makeReport(2023, 6);
        report.fetchCustomsData = jest.fn().mockResolvedValue([]);
        await report.readCustomsDeclarationsCheckouts();
        expect(report.fetchCustomsData).toHaveBeenCalledWith('checkouts');
      });
    });

    describe('generate', () => {
      let loadInvoiceArrivals;

      beforeEach(() => {
        ({loadInvoiceArrivals} = require('../modules/reports/remote'));
        require('./firebase').getIdToken.mockResolvedValue('id-token');
      });

      it('resolves with the pdf after fetching all data', async () => {
        loadInvoiceArrivals.mockResolvedValue([
          makeArrivalRecord({
            date: '2023-06-01', time: '10:00', lastname: 'Muster',
            paymentMethod: {method: 'invoice', invoiceRecipientName: 'MG Ragaz'},
          }),
        ]);
        const fakePdf = {getBase64: jest.fn()};
        pdfMake.createPdf.mockReturnValue(fakePdf);

        const report = makeReport(2023, 6);
        // Stub customs data methods to resolve immediately
        report.readCustomsDeclarationsInvoices = jest.fn().mockResolvedValue([]);
        report.readCustomsDeclarationsCheckouts = jest.fn().mockResolvedValue([]);

        await expect(report.generate()).resolves.toBe(fakePdf);
        expect(loadInvoiceArrivals.mock.calls).toEqual([[2023, 6, 'id-token']]);
        expect(JSON.stringify(pdfMake.createPdf.mock.calls[0][0].content)).toContain('MG Ragaz');
      });

      it('rejects when the arrivals cannot be read', async () => {
        const {AppApiError} = require('./appApi');
        const refusal = new AppApiError('Failed to GET reports/invoices/arrivals?year=2023&month=6: 403', 403,
          'admin-required');
        loadInvoiceArrivals.mockRejectedValue(refusal);

        const report = makeReport(2023, 6);
        report.readCustomsDeclarationsInvoices = jest.fn().mockResolvedValue([]);
        report.readCustomsDeclarationsCheckouts = jest.fn().mockResolvedValue([]);

        await expect(report.generate()).rejects.toBe(refusal);
        expect(pdfMake.createPdf).not.toHaveBeenCalled();
      });

      it.each([
        ['invoices', 'readCustomsDeclarationsInvoices'],
        ['checkouts', 'readCustomsDeclarationsCheckouts'],
      ])('rejects when the customs %s cannot be read', async (_, method) => {
        loadInvoiceArrivals.mockResolvedValue([]);
        const failure = new Error('customs down');

        const report = makeReport(2023, 6);
        report.readCustomsDeclarationsInvoices = jest.fn().mockResolvedValue([]);
        report.readCustomsDeclarationsCheckouts = jest.fn().mockResolvedValue([]);
        report[method] = jest.fn().mockRejectedValue(failure);

        await expect(report.generate()).rejects.toBe(failure);
        expect(pdfMake.createPdf).not.toHaveBeenCalled();
      });
    });
  });
});
