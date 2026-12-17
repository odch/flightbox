describe('util', () => {
  describe('InvoicesReportData', () => {
    let InvoicesReportData;
    let loadInvoiceArrivals;
    let getIdToken;

    beforeEach(() => {
      global.__CONF__ = {
        aerodrome: {
          ICAO: 'LSZT',
          runways: [{name: '10', type: 'A'}, {name: '28', type: 'A'}],
        },
        enabledFlightTypes: {0: 'private', 1: 'instruction'},
        memberManagement: false,
      };

      jest.resetModules();
      jest.mock('./firebase');
      jest.mock('../modules/reports/remote');

      ({getIdToken} = require('./firebase'));
      getIdToken.mockResolvedValue('id-token');
      ({loadInvoiceArrivals} = require('../modules/reports/remote'));
      InvoicesReportData = require('./InvoicesReportData').default;
    });

    // The arrivals as the API's records: a list with a key and val()
    function makeArrivalsRecords(arrivals) {
      return arrivals.map((arrival, i) => ({
        key: `-Na${i}`,
        val: () => ({
          dateTime: new Date(`${arrival.date}T${arrival.time}:00`).toISOString(),
          immatriculation: 'HB-KOF',
          paymentMethod: arrival.paymentMethod,
        }),
      }));
    }

    describe('readArrivals', () => {
      it('reads the invoice arrivals of the month through the API with the ID token', async () => {
        const records = makeArrivalsRecords([
          {date: '2023-06-01', time: '10:00', paymentMethod: {method: 'cash'}},
        ]);
        loadInvoiceArrivals.mockResolvedValue(records);

        const report = new InvoicesReportData(2023, 6);

        await expect(report.readArrivals()).resolves.toBe(records);
        expect(loadInvoiceArrivals.mock.calls).toEqual([[2023, 6, 'id-token']]);
      });

      it('rejects with the error of the API', async () => {
        const failure = new Error('Failed to GET reports/invoices/arrivals?year=2023&month=6: 403');
        loadInvoiceArrivals.mockRejectedValue(failure);

        await expect(new InvoicesReportData(2023, 6).readArrivals()).rejects.toBe(failure);
      });

      it('does not ask the API without an ID token', async () => {
        const failure = new Error('no user');
        getIdToken.mockRejectedValue(failure);

        await expect(new InvoicesReportData(2023, 6).readArrivals()).rejects.toBe(failure);
        expect(loadInvoiceArrivals).not.toHaveBeenCalled();
      });
    });

    // collect() is the wiring InvoicesExcelReport.generate() actually calls in
    // production: readArrivals + the two customs endpoints, fed into groupAll.
    // Nothing else exercises it end to end.
    describe('collect', () => {
      it('fetches arrivals and customs data and groups them by recipient', async () => {
        loadInvoiceArrivals.mockResolvedValue(makeArrivalsRecords([
          {
            date: '2023-06-01', time: '10:00',
            paymentMethod: {method: 'invoice', status: 'paid', invoiceRecipientName: 'Company A'},
          },
          {
            date: '2023-06-02', time: '11:00',
            paymentMethod: {method: 'checkout', status: 'paid'},
          },
        ]));

        const report = new InvoicesReportData(2023, 6);
        report.readCustomsDeclarationsInvoices = jest.fn().mockResolvedValue([
          {invoiceRecipientName: 'Company A', date: '2023-06-01', fee: 10},
        ]);
        report.readCustomsDeclarationsCheckouts = jest.fn().mockResolvedValue([
          {date: '2023-06-03', fee: 5},
        ]);

        const {recipientNames, arrivalRecipients, customsRecipients} = await report.collect();

        expect(recipientNames).toEqual(['Online-Zahlungen', 'Company A']);
        expect(arrivalRecipients['Company A']).toHaveLength(1);
        expect(customsRecipients['Company A']).toHaveLength(1);
        // The checkout customs declarations are filed under the same recipient
        // name as checkout arrivals.
        expect(customsRecipients['Online-Zahlungen']).toHaveLength(1);
      });

      it('excludes pending arrivals, matching the PDF report', async () => {
        loadInvoiceArrivals.mockResolvedValue(makeArrivalsRecords([
          {
            date: '2023-06-01', time: '10:00',
            paymentMethod: {method: 'invoice', status: 'pending', invoiceRecipientName: 'Company A'},
          },
        ]));

        const report = new InvoicesReportData(2023, 6);
        report.readCustomsDeclarationsInvoices = jest.fn().mockResolvedValue([]);
        report.readCustomsDeclarationsCheckouts = jest.fn().mockResolvedValue([]);

        const {recipientNames, arrivalRecipients} = await report.collect();

        // The checkout recipient placeholder is always present (it carries the
        // customs checkouts group even when there are none); the pending
        // arrival's recipient must not be.
        expect(recipientNames).toEqual(['Online-Zahlungen']);
        expect(arrivalRecipients['Company A']).toBeUndefined();
      });

      it('rejects when a customs endpoint fails', async () => {
        loadInvoiceArrivals.mockResolvedValue(makeArrivalsRecords([]));

        const report = new InvoicesReportData(2023, 6);
        report.readCustomsDeclarationsInvoices = jest.fn().mockRejectedValue(new Error('down'));
        report.readCustomsDeclarationsCheckouts = jest.fn().mockResolvedValue([]);

        await expect(report.collect()).rejects.toThrow('down');
      });

      // The Excel report of an admin without the server's admin entry: the
      // refusal reaches the form, never an empty workbook
      it('rejects with the refusal of the arrivals', async () => {
        const {AppApiError} = require('./appApi');
        const refusal = new AppApiError('Failed to GET reports/invoices/arrivals?year=2023&month=6: 403', 403,
          'admin-required');
        loadInvoiceArrivals.mockRejectedValue(refusal);

        const report = new InvoicesReportData(2023, 6);
        report.readCustomsDeclarationsInvoices = jest.fn().mockResolvedValue([]);
        report.readCustomsDeclarationsCheckouts = jest.fn().mockResolvedValue([]);

        await expect(report.collect()).rejects.toBe(refusal);
      });
    });
  });
});
