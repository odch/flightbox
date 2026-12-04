import React from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components';

// Green for an approval, red for a rejection or a revocation, the main
// colour for a request that waits
const edgeColor = (props: { $status: string; theme: any }) => {
  if (props.$status === 'approved') {
    return '#28a745';
  }
  return props.$status === 'pending' ? props.theme.colors.main : '#dc3545';
};

const Box = styled.div<{ $status: string }>`
  margin-bottom: 1em;
  padding: 0.5em 0.75em;
  background-color: #f8f9fa;
  border-left: 3px solid ${edgeColor};
  text-align: left;
  line-height: 1.4;
  white-space: pre-line;
  overflow-wrap: anywhere;
`;

const Label = styled.div`
  margin-bottom: 0.25em;
  color: #666;
  font-size: 0.9em;
`;

interface PprAnswerProps {
  status: string;
  remarks: string;
  // Answered automatically, as on submission; else by an admin
  automatic?: boolean;
  dataCy?: string;
}

// The aerodrome's answer to a pilot: the information for pilots of an
// automatic approval or the remark of an admin's, or the reason of a
// rejection or a revocation. Labelled as in the emails. For a request that
// waits for an admin (status 'pending'): the information of its receipt.
const PprAnswer = ({ status, remarks, automatic = true, dataCy }: PprAnswerProps) => {
  const { t } = useTranslation();
  let label = 'ppr.reason';
  if (status === 'approved') {
    label = automatic ? 'ppr.pilotInfo' : 'ppr.approvalRemarks';
  } else if (status === 'pending') {
    label = 'ppr.pilotInfo';
  }
  return (
    <Box $status={status} data-cy={dataCy}>
      <Label>{t(label)}</Label>
      {remarks}
    </Box>
  );
};

export default PprAnswer;
