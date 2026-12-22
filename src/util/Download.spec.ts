import Download from './Download';

const TYPE = 'data:text/csv;charset=utf-8';

// The file a browser saves from a link. link.href is the link as the
// browser parses it (a line break that is not encoded is gone), its data
// end at a «#», and the bytes behind the %xx are read as UTF-8.
const fileOf = (link: HTMLAnchorElement) => {
  const [data] = link.href.split('#');
  const comma = data.indexOf(',');
  const bytes = data.slice(comma + 1)
    .replace(/%([0-9a-f]{2})/gi, (encoded, hex) => String.fromCharCode(parseInt(hex, 16)));
  return {name: link.download, type: data.slice(0, comma), text: Buffer.from(bytes, 'latin1').toString('utf8')};
};

// All files the browser saves when the download starts.
const savedFiles = (download: {start: () => void}) => {
  const files: ReturnType<typeof fileOf>[] = [];
  const save = (event: MouseEvent) => {
    event.preventDefault(); // jsdom cannot follow it
    files.push(fileOf(event.target as HTMLAnchorElement));
  };
  document.addEventListener('click', save);
  download.start();
  document.removeEventListener('click', save);
  return files;
};

describe('util', () => {
  describe('Download', () => {
    let appendChildSpy, createElementSpy, mockLink, clickSpy;

    beforeEach(() => {
      clickSpy = jest.fn();
      mockLink = {
        setAttribute: jest.fn(),
        click: clickSpy
      };
      createElementSpy = jest.spyOn(document, 'createElement').mockReturnValue(mockLink);
      appendChildSpy = jest.spyOn(document.body, 'appendChild').mockImplementation((node: Node) => node);
      // Ensure msSaveOrOpenBlob is not present
      delete (window.navigator as any).msSaveOrOpenBlob;
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('creates a Download with filename, mimeType, and content', () => {
      const dl = new Download('report.csv', 'text/csv', 'data:text/csv,hello');
      expect(dl.filename).toBe('report.csv');
      expect(dl.mimeType).toBe('text/csv');
      expect(dl.content).toBe('data:text/csv,hello');
    });

    it('starts download by creating an anchor element and clicking it', () => {
      const dl = new Download('test.csv', 'text/csv', 'data:text/csv,content');
      dl.start();
      expect(document.createElement).toHaveBeenCalledWith('a');
      expect(mockLink.setAttribute).toHaveBeenCalledWith('href', expect.any(String));
      expect(mockLink.setAttribute).toHaveBeenCalledWith('download', 'test.csv');
      expect(document.body.appendChild).toHaveBeenCalledWith(mockLink);
      expect(mockLink.click).toHaveBeenCalled();
    });
  });

  describe('the file a Download saves', () => {
    const saved = (csv: string) =>
      savedFiles(new Download('report.csv', 'text/csv;charset=utf-8;', `${TYPE},${csv}`));

    afterEach(() => {
      document.body.innerHTML = '';
    });

    // Each in a remark with a row after it: at a «#» that is not encoded the
    // file ends without an error
    it.each([
      ['a «#»', 'Rechnung #12'],
      ['several «#»', '#1, #2 ## #'],
      ['a «%»', '100 % bezahlt, 5%'],
      ['a «%23» as it is written', '%23 %C3%BC %0A %25'],
      ['«?», «&», «+», «;» and «=»', 'Wer? Ich & Du + Co; 1=1'],
      ['quotes', '"Müller ""Hans"" d\'Arc"'],
      ['line breaks', '"erste\nzweite\r\ndritte"'],
      ['umlauts', 'Zürich, Genève, Łódź'],
      ['emoji', '🛩️ 👩‍✈️'],
    ])('holds %s and all that follows', (label, remark) => {
      const csv = `Datum,Bemerkung\n1,${remark}\n2,bezahlt\n`;
      expect(saved(csv)).toEqual([{name: 'report.csv', type: TYPE, text: csv}]);
    });

    it('holds every ASCII character', () => {
      const csv = Array.from({length: 128}, (_, code) => `${code},${String.fromCharCode(code)}\n`).join('');
      expect(saved(csv)).toEqual([{name: 'report.csv', type: TYPE, text: csv}]);
    });
  });

  // The three reports that are saved through it. They read __CONF__ when
  // they are loaded.
  describe('the CSV reports', () => {
    const AIRSTAT = 'ACREG,LASTNAME,REMARKS\nHBKOF,Muster,Rechnung #12\nHBABC,Müller,bezahlt\n';
    const LANDINGS = 'Registration,MTOW,Landings,Club,Homebase,InvalidMTOW\nHB#1,750,2,,,\nHBKOF,750,2,,,';
    const YEARLY_SUMMARY = [
      'Month,RWY06,RWY24,PrivatePax,PrivateLocal,PrivateAway,PrivateCircuits,InstructionPax,InstructionLocal,'
        + 'InstructionAway,InstructionCircuits,CommercialPax,CommercialLocal,Helicopter,Total,TotalCircuits',
      ...Array.from({length: 12}, (_, month) => `${month + 1}${',0'.repeat(15)}`),
    ].join('\n');

    beforeEach(() => {
      (global as any).__CONF__ = {
        aerodrome: {ICAO: 'LSZT', runways: [{name: '06'}, {name: '24'}]},
        enabledFlightTypes: ['private'],
      };
      jest.resetModules();
      jest.doMock('./firebase', () => ({getIdToken: () => Promise.resolve('id-token')}));
      jest.doMock('./aircrafts', () => ({fetch: () => Promise.resolve({club: {}, homeBase: {}})}));
      jest.doMock('../modules/reports/remote', () => ({
        loadAirstatCsv: () => Promise.resolve(AIRSTAT),
        loadLandingArrivals: () => Promise.resolve(['HB#1', 'HBKOF'].map(immatriculation => (
          {val: () => ({immatriculation, mtow: 750, landingCount: 2})}
        ))),
      }));
    });

    afterEach(() => {
      delete (global as any).__CONF__;
      document.body.innerHTML = '';
    });

    it.each([
      ['airstat report', './MovementReport', [2026, 12, {internal: true}], 'ARP_LSZT_122026_internal.csv', AIRSTAT],
      ['landings report', './LandingsReport', [2026, 12], 'landings_2026-12-01_2026-12-31.csv', LANDINGS],
      ['yearly summary', './YearlySummaryReport', [2026, {}], 'summary_2026.csv', YEARLY_SUMMARY],
    ])('saves the %s whole, under its name', async (label, path, parameters, name, text) => {
      const Report = require(path).default;
      const download = await new Report(...parameters).generate();
      expect(savedFiles(download)).toEqual([{name, type: TYPE, text}]);
    });
  });
});
