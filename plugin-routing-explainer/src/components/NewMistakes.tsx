import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Text } from '@twilio-paste/core/text';
import type { LintFinding } from '../types';

/** Mistakes that the edited workflow has and the saved one does not. */
export const NewMistakes: React.FC<{ findings: LintFinding[] }> = ({ findings }) =>
  findings.length === 0 ? null : (
    <Alert variant={findings.some((f) => f.severity === 'error') ? 'error' : 'warning'}>
      <Text as="p" fontWeight="fontWeightSemibold">
        Check this before you save it
      </Text>
      {findings.map((f, i) => (
        <Text as="p" key={i}>
          {f.location}: {f.message} {f.hint}
        </Text>
      ))}
    </Alert>
  );
