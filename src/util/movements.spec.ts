import { localToFirebase, firebaseToLocal, compareDescending, compareAscending, isLocked, mayChangeMovement, transferValues } from './movements';

describe('util', () => {
  describe('movements', () => {
    describe('local to firebase', () => {
      it('replaces local date with UTC', () => {
        const movement = {
          date: '2015-12-25',
          time: '13:30',
        };

        const forFirebase = localToFirebase(movement as any);

        expect(forFirebase.date).toBe(undefined);
        expect(forFirebase.time).toBe(undefined);
        expect(forFirebase.dateTime).toBe('2015-12-25T12:30:00.000Z');
      });

      it('adds negative timestamp', () => {
        const movement = {
          date: '2015-12-25',
          time: '13:30',
        };

        const forFirebase = localToFirebase(movement as any);

        expect(forFirebase.negativeTimestamp).toBe(-1451046600000);
      });

      it('lets other values unchanged', () => {
        const movement = {
          date: '2015-12-25',
          time: '13:30',
          aircraftType: 'DR40',
        };

        const forFirebase = localToFirebase(movement as any);

        expect(forFirebase.aircraftType).toBe('DR40');
      });
    });

    describe('firebase to local', () => {
      it('replaces UTC with local date', () => {
        const movement = {
          dateTime: '2015-12-25T12:30:00.000Z',
        };

        const local = firebaseToLocal(movement as any);

        expect(local.date).toBe('2015-12-25');
        expect(local.time).toBe('13:30');
        expect(local.dateTime).toBe(undefined);
      });

      it('removes negative timestamp', () => {
        const movement = {
          dateTime: '2015-12-25T12:30:00.000Z',
          negativeTimestamp: -1451046600000,
        };

        const local = firebaseToLocal(movement as any);

        expect(local.negativeTimestamp).toBe(undefined);
      });

      it('lets other values unchanged', () => {
        const movement = {
          dateTime: '2015-12-25T12:30:00.000Z',
          aircraftType: 'DR40',
        };

        const local = firebaseToLocal(movement as any);

        expect(local.aircraftType).toBe('DR40');
      });
    });

    describe('compareDescending', () => {
      it('returns 1 if first movement is before second movement', () => {
        const a = {
          date: '2016-03-07',
          time: '09:45',
        };
        const b = {
          date: '2016-03-08',
          time: '08:30',
        };

        expect(compareDescending(a as any, b as any)).toBe(1);
      });

      it('returns -1 if first movement is after second movement', () => {
        const a = {
          date: '2016-03-08',
          time: '08:30',
        };
        const b = {
          date: '2016-03-07',
          time: '09:45',
        };

        expect(compareDescending(a as any, b as any)).toBe(-1);
      });

      it('returns 1 if same time and immatriculation of a comes after b (lexicographically)', () => {
        const a = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: 'HB-KOF',
        };
        const b = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: 'HB-KFW',
        };

        expect(compareDescending(a as any, b as any)).toBe(1);
      });

      it('returns -1 if same time and immatriculation of a comes before b (lexicographically)', () => {
        const a = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: 'HB-KFW',
        };
        const b = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: 'HB-KOF',
        };

        expect(compareDescending(a as any, b as any)).toBe(-1);
      });
    });

    describe('compareAscending', () => {
      it('returns -1 if first movement is before second movement', () => {
        const a = {
          date: '2016-03-07',
          time: '09:45',
        };
        const b = {
          date: '2016-03-08',
          time: '08:30',
        };

        expect(compareAscending(a as any, b as any)).toBe(-1);
      });

      it('returns 1 if first movement is after second movement', () => {
        const a = {
          date: '2016-03-08',
          time: '08:30',
        };
        const b = {
          date: '2016-03-07',
          time: '09:45',
        };

        expect(compareAscending(a as any, b as any)).toBe(1);
      });

      it('returns 1 if same time and immatriculation of a comes after b (lexicographically)', () => {
        const a = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: 'HB-KOF',
        };
        const b = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: 'HB-KFW',
        };

        expect(compareAscending(a as any, b as any)).toBe(1);
      });

      it('returns -1 if same time and immatriculation of a comes before b (lexicographically)', () => {
        const a = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: 'HB-KFW',
        };
        const b = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: 'HB-KOF',
        };

        expect(compareAscending(a as any, b as any)).toBe(-1);
      });
    });

    describe('isLocked', () => {
      it('returns true if movement is before lock date', () => {
        const movement = {
          date: '2016-03-06',
          time: '09:45',
        };
        const lockDate = new Date('2016-03-07').getTime();

        expect(isLocked(movement as any, lockDate)).toBe(true);
      });

      it('returns true if movement is at lock date', () => {
        const movement = {
          date: '2016-03-07',
          time: '23:59',
        };
        const lockDate = new Date('2016-03-07').getTime();

        expect(isLocked(movement as any, lockDate)).toBe(true);
      });

      it('returns true if movement is after lock date', () => {
        const movement = {
          date: '2016-03-08',
          time: '00:00',
        };
        const lockDate = new Date('2016-03-07').getTime();

        expect(isLocked(movement as any, lockDate)).toBe(false);
      });
    });

    describe('mayChangeMovement', () => {
      const PILOT = { admin: false, guest: false, kiosk: false, email: 'pilot@example.com' };
      const own = { createdBy: 'pilot@example.com' };
      const foreign = { createdBy: 'other@example.com' };
      const ownerless = {};

      afterEach(() => {
        delete (global as any).__CONF__;
      });

      describe('where logins are personal', () => {
        beforeEach(() => {
          (global as any).__CONF__ = { loginForm: 'email' };
        });

        it('lets pilots change only the movements created with their e-mail', () => {
          expect(mayChangeMovement(PILOT, own)).toBe(true);
          expect(mayChangeMovement(PILOT, foreign)).toBe(false);
          expect(mayChangeMovement(PILOT, ownerless)).toBe(false);
          // As the rules: the address as it is, no case folding
          expect(mayChangeMovement(PILOT, { createdBy: 'Pilot@example.com' })).toBe(false);
        });

        it('lets logins with read access change only their own movements', () => {
          const reader = { ...PILOT, readAccess: true };

          expect(mayChangeMovement(reader, own)).toBe(true);
          expect(mayChangeMovement(reader, foreign)).toBe(false);
        });

        it('lets admins change every movement', () => {
          const admin = { ...PILOT, admin: true };

          expect(mayChangeMovement(admin, foreign)).toBe(true);
          expect(mayChangeMovement(admin, ownerless)).toBe(true);
        });

        it('lets the guest and kiosk sessions change only movements without a creator', () => {
          const guest = { admin: false, guest: true, kiosk: false, email: null };
          const kiosk = { admin: false, guest: false, kiosk: true, email: null };

          expect(mayChangeMovement(guest, ownerless)).toBe(true);
          expect(mayChangeMovement(guest, { createdBy: null })).toBe(true);
          expect(mayChangeMovement(guest, foreign)).toBe(false);
          expect(mayChangeMovement(kiosk, ownerless)).toBe(true);
          expect(mayChangeMovement(kiosk, foreign)).toBe(false);
        });

        it('lets no one change a movement without being signed in or without an e-mail', () => {
          expect(mayChangeMovement(null, own)).toBe(false);
          expect(mayChangeMovement(undefined, ownerless)).toBe(false);
          expect(mayChangeMovement({ ...PILOT, email: null }, ownerless)).toBe(false);
          expect(mayChangeMovement({ ...PILOT, email: '' }, { createdBy: '' })).toBe(false);
        });
      });

      it('lets everyone change every movement where logins are shared', () => {
        (global as any).__CONF__ = { loginForm: 'username' };

        expect(mayChangeMovement(PILOT, foreign)).toBe(true);
        expect(mayChangeMovement(null, ownerless)).toBe(true);
      });

      it('lets everyone change every movement without a project config', () => {
        expect(mayChangeMovement(PILOT, foreign)).toBe(true);
      });
    });

    describe('compareDescending - same time and same immatriculation', () => {
      it('returns 0 if same time and same immatriculation', () => {
        const a = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: 'HB-KFW',
        };
        const b = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: 'HB-KFW',
        };

        expect(compareDescending(a as any, b as any)).toBe(0);
      });
    });

    describe('sorting with null immatriculation (anonymized records)', () => {
      it('compareDescending does not crash when immatriculation is null', () => {
        const a = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: null,
        };
        const b = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: 'HB-KFW',
        };

        expect(() => compareDescending(a as any, b as any)).not.toThrow();
        expect(compareDescending(a as any, b as any)).toBe(-1);
      });

      it('compareAscending does not crash when immatriculation is null', () => {
        const a = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: 'HB-KFW',
        };
        const b = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: null,
        };

        expect(() => compareAscending(a as any, b as any)).not.toThrow();
        expect(compareAscending(a as any, b as any)).toBe(1);
      });

      it('compareDescending returns 0 when both immatriculations are null', () => {
        const a = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: null,
        };
        const b = {
          date: '2016-03-08',
          time: '08:30',
          immatriculation: null,
        };

        expect(compareDescending(a as any, b as any)).toBe(0);
      });
    });

    describe('transferValues', () => {
      it('transfers values which are not undefined and not null', () => {
        const source = {
          val1: undefined,
          val2: null,
          val3: 'foo',
        };
        const target = {};

        transferValues(source, target as any, ['val1', 'val2', 'val3'] as any);

        const props: string[] = [];

        for (const key in target) {
          if (target.hasOwnProperty(key)) {
            props.push(key);
          }
        }

        expect(props.length).toBe(1);
        expect(props[0]).toBe('val3');
        expect((target as any).val3).toBe('foo');
      });

      it('takes default value if value is null or undefined', () => {
        const source = {
          val1: undefined,
        };
        const target = {};

        transferValues(source, target as any, [{ name: 'val1', defaultValue: 0 }] as any);

        expect((target as any).val1).toBe(0);
      });
    });
  });
});
