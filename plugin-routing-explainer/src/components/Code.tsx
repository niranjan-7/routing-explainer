import * as React from 'react';
import { Box } from '@twilio-paste/core/box';

/** Monospace expression text that wraps instead of overflowing. */
export const Code: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Box
    as="code"
    display="block"
    fontFamily="fontFamilyCode"
    fontSize="fontSize20"
    backgroundColor="colorBackground"
    padding="space20"
    borderRadius="borderRadius20"
    style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
  >
    {children}
  </Box>
);
