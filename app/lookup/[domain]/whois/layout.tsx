import type { FC, ReactNode } from 'react';

import { SearchScope } from './_components/search-scope';
import { SourceSelector } from './_components/source-selector';

type WhoisResultsLayoutProps = {
  children: ReactNode;
};

const WhoisResultsLayout: FC<WhoisResultsLayoutProps> = ({ children }) => (
  <>
    <SourceSelector />
    <SearchScope>{children}</SearchScope>
  </>
);

export default WhoisResultsLayout;
