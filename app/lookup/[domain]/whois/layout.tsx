import type { FC, ReactNode } from 'react';

import { SourceSelector } from './_components/source-selector';

type WhoisResultsLayoutProps = {
  children: ReactNode;
};

const WhoisResultsLayout: FC<WhoisResultsLayoutProps> = ({ children }) => (
  <>
    <SourceSelector />
    {children}
  </>
);

export default WhoisResultsLayout;
