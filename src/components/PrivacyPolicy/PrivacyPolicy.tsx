import React from 'react';
import styled from 'styled-components';
import dates from '../../util/dates';
import type { PrivacyPolicyDetails, RetentionPeriods } from '../../modules/settings/privacyPolicy/types';
import type { PrivacyPolicyFacts } from './facts';
import TextV1 from './TextV1';

export interface PrivacyPolicyTextProps {
  details: PrivacyPolicyDetails;
  facts: PrivacyPolicyFacts;
  retention: RetentionPeriods;
}

// The versions of the standard text, all of which an aerodrome may still
// have published: a new one is added, the old ones stay
const TEXTS: Record<number, React.ComponentType<PrivacyPolicyTextProps>> = {
  1: TextV1,
};

export const CURRENT_TEXT_VERSION = Math.max(...Object.keys(TEXTS).map(Number));

const Article = styled.article`
  max-width: 46em;
  line-height: 1.5;
  overflow-wrap: break-word;
  hyphens: auto;

  h1, h2 {
    hyphens: manual;
  }

  h1 {
    font-size: 1.8em;
    line-height: 1.2;
    margin-bottom: 0.3em;
  }

  h2 {
    font-size: 1.25em;
    font-weight: bold;
    line-height: 1.3;
    margin: 1.8em 0 0.6em;
  }

  p, ul, address, table {
    margin-bottom: 1em;
  }

  address {
    font-style: normal;
  }

  strong {
    font-weight: bold;
  }

  ul {
    list-style: disc;
    padding-left: 1.3em;
  }

  li {
    margin-bottom: 0.3em;
  }

  a {
    color: inherit;
    text-decoration: underline;
  }

  table {
    width: 100%;
    border-collapse: collapse;
  }

  th, td {
    text-align: left;
    vertical-align: top;
    padding: 0.5em 1em 0.5em 0;
    border-bottom: 1px solid #ddd;
  }

  th, td:first-child {
    font-weight: bold;
  }

  /* The cells of a row below each other, each with the name of its column */
  @media (max-width: 600px) {
    thead {
      display: none;
    }

    tr {
      display: block;
      padding: 0.6em 0;
      border-bottom: 1px solid #ddd;
    }

    td {
      display: block;
      padding: 0;
      border: 0;
    }

    td:nth-child(n + 3)::before {
      content: attr(data-label) ': ';
    }
  }
`;

const Published = styled.p`
  color: #666;
`;

interface PrivacyPolicyProps extends PrivacyPolicyTextProps {
  // Not in the preview
  publishedAt?: string;
}

/**
 * The privacy policy of the aerodrome for its Flightbox, from the entries
 * of its admins, the project's configuration and the retention periods.
 */
const PrivacyPolicy = ({ details, facts, retention, publishedAt }: PrivacyPolicyProps) => {
  const Text = TEXTS[details.textVersion] || TEXTS[CURRENT_TEXT_VERSION];
  return (
    <Article lang="de" data-cy="privacy-policy">
      <h1>Datenschutzerklärung für Flightbox{details.customs && ' und Customs'}</h1>
      <Published>
        Flugplatz {facts.aerodromeName}
        {publishedAt && <>, veröffentlicht am {dates.formatDate(dates.isoUtcToLocal(publishedAt).date)}</>}
      </Published>
      <Text details={details} facts={facts} retention={retention}/>
    </Article>
  );
};

export default PrivacyPolicy;
