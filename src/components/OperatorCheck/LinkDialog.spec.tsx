import React from 'react';
import '../../i18n';
import {renderWithTheme, screen, fireEvent} from '../../../test/renderWithTheme';
import LinkDialog, {compatibleCandidates} from './LinkDialog';
import {DATE, rows} from '../../modules/movementDetections/testFixtures';
import {LinkCandidate} from '../../modules/movementDetections/types';

jest.mock('scroll-into-view', () => jest.fn());

global.requestAnimationFrame = (callback => {
  callback(0);
  return 0;
}) as typeof requestAnimationFrame;

const candidates: LinkCandidate[] = [
  {type: 'departure', key: 'dep1', time: '09:02', immatriculation: 'HBXYZ', runway: '30', route: 'W'},
  {type: 'arrival', key: 'arr1', time: '10:42', immatriculation: 'HBXYZ', runway: '30', landingCount: 1},
  {type: 'arrival', key: 'arr2', time: '11:15', immatriculation: 'DEAAA'},
];

const loaded = {date: DATE, loading: false, data: candidates};

const renderDialog = (props: any = {}) => {
  const onConfirm = jest.fn();
  const loadLinkCandidates = jest.fn();
  const utils = renderWithTheme(
    <LinkDialog
      row={rows['d_adsb_icao_4b0001_L_29712400']}
      date={DATE}
      linkCandidates={loaded}
      loadLinkCandidates={loadLinkCandidates}
      onConfirm={onConfirm}
      onCancel={jest.fn()}
      {...props}
    />
  );
  return {...utils, onConfirm, loadLinkCandidates};
};

describe('OperatorCheck', () => {
  describe('LinkDialog', () => {
    it('loads the candidates of the day on open', () => {
      const {loadLinkCandidates} = renderDialog({linkCandidates: {date: null, loading: false, data: []}});
      expect(loadLinkCandidates).toHaveBeenCalledWith(DATE);
      expect(screen.getByText('Bitte warten ...')).toBeInTheDocument();
    });

    it('labels the movement input', () => {
      renderDialog();
      expect(screen.getByLabelText('Bewegung')).toBe(screen.getByRole('textbox'));
    });

    it('shows every candidate of a busy day without typing', () => {
      const many: LinkCandidate[] = Array.from({length: 25}, (_, i) => ({
        type: 'arrival', key: `arr${i}`, time: `${String(8 + Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`,
        immatriculation: `HBA${String(i).padStart(2, '0')}`,
      }));
      renderDialog({linkCandidates: {date: DATE, loading: false, data: many}});
      fireEvent.focus(screen.getByRole('textbox'));
      expect(screen.getByText(/HBA24/)).toBeInTheDocument();
      expect(screen.queryByText(/Too many options/)).toBeNull();
    });

    it('offers only compatible candidates and links the chosen one', () => {
      const {onConfirm} = renderDialog();
      fireEvent.focus(screen.getByRole('textbox'));

      expect(screen.getByText('10:42 · HBXYZ · Ankunft · Piste 30')).toBeInTheDocument();
      expect(screen.getByText('11:15 · DEAAA · Ankunft')).toBeInTheDocument();
      expect(screen.queryByText(/09:02/)).toBeNull();

      const confirm = screen.getByRole('button', {name: /^link Verknüpfen$/});
      expect(confirm).toBeDisabled();

      fireEvent.mouseDown(screen.getByText('10:42 · HBXYZ · Ankunft · Piste 30'));
      expect(confirm).not.toBeDisabled();
      fireEvent.click(confirm);

      expect(onConfirm).toHaveBeenCalledWith({action: 'link', movement: {type: 'arrival', key: 'arr1'}});
    });

    it('shows the remember hint for a row without registration only', () => {
      renderDialog();
      expect(screen.getByText('Die Immatrikulation wird für diese Adresse gespeichert.')).toBeInTheDocument();
    });

    it('shows no remember hint when the registration is known', () => {
      renderDialog({row: rows['d_adsb_icao_4b1a2c_T_29712345']});
      expect(screen.queryByText('Die Immatrikulation wird für diese Adresse gespeichert.')).toBeNull();
    });

    it('says when there are no candidates', () => {
      renderDialog({row: rows['d_adsb_icao_4b1a2c_T_29712345'], linkCandidates: {date: DATE, loading: false, data: [candidates[1]]}});
      expect(screen.getByText('Keine passenden Bewegungen an diesem Tag.')).toBeInTheDocument();
      expect(screen.queryByRole('textbox')).toBeNull();
    });

    describe('compatibleCandidates', () => {
      it('maps detection kinds to movement types', () => {
        const types = (row: any) => compatibleCandidates(row, candidates).map(c => c.key);
        expect(types(rows['d_adsb_icao_4b1a2c_T_29712345'])).toEqual(['dep1']);
        expect(types(rows['d_adsb_icao_4b0001_L_29712400'])).toEqual(['arr1', 'arr2']);
        expect(types(rows['d_ogn_flarm_abcdef_G_29712500'])).toEqual(['dep1', 'arr1', 'arr2']);
        expect(types(rows.t_HBTOW)).toEqual(['arr1', 'arr2']);
      });
    });
  });
});
