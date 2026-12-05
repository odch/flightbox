import React from 'react';
import {render, screen} from '@testing-library/react';
import LabeledBox from './LabeledBox';

describe('components', () => {
  describe('LabeledBox', () => {
    it('is built correctly', () => {
      const labeledBox = (
        <LabeledBox label="My label" className="my-class">
          <div>child1</div>
          <div>child2</div>
        </LabeledBox>
      );

      const { container } = render(labeledBox);

      expect(container).toMatchSnapshot();
    });

    it('renders its label as a heading', () => {
      render(<LabeledBox label="My label"><div>child</div></LabeledBox>);

      expect(screen.getByRole('heading', { level: 2, name: 'My label' })).toBeInTheDocument();
    });
  });
});
