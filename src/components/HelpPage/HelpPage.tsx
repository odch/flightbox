import React, { useEffect, useRef } from 'react';
import LabeledBox from '../LabeledBox';
import JumpNavigation from '../JumpNavigation';
import VerticalHeaderLayout from '../VerticalHeaderLayout';
import ContactText from '../ContactText';
import getQuestions from './questions';
import QuestionsList from './QuestionsList';
import Content from './Content';
import { useTranslation } from 'react-i18next';

interface HelpPageProps {
  // The notes of the aerodrome's admins at the top (admin tab help-text),
  // null without
  helpText?: string | null;
  loadHelpText?: () => void;
}

const HelpPage = ({ helpText = null, loadHelpText }: HelpPageProps) => {
  const { t } = useTranslation();
  const boxes = useRef<(HTMLElement | null)[]>([]);
  const noticeBox = useRef<HTMLDivElement | null>(null);

  // Each time the page opens, so a changed text shows
  useEffect(() => {
    if (loadHelpText) {
      loadHelpText();
    }
  }, [loadHelpText]);

  const scrollToNotice = () => {
    if (noticeBox.current) {
      noticeBox.current.scrollIntoView();
    }
  };

  const questions = getQuestions(t, { onNoticeClick: helpText ? scrollToNotice : undefined });

  const handleItemClick = (index: number) => {
    const domNode = boxes.current[index];
    if (domNode) {
      domNode.scrollIntoView();
    }
  };

  return (
    <VerticalHeaderLayout>
      <Content>
        <JumpNavigation/>
        {helpText && (
          <LabeledBox ref={noticeBox} label={t('help.noticeTitle')} className="help-text">
            <ContactText text={helpText}/>
          </LabeledBox>
        )}
        <QuestionsList questions={questions} onClick={handleItemClick}/>
        {questions.map((question, index) => (
          <LabeledBox
            key={index}
            ref={box => { boxes.current[index] = box; }}
            label={(index + 1) + '. ' + question.question}
          >
            <div>
              {question.answer}
            </div>
          </LabeledBox>
        ))}
      </Content>
    </VerticalHeaderLayout>
  );
};

export default HelpPage;
