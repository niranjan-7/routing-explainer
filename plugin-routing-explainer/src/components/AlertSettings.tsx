import * as React from 'react';
import { Box } from '@twilio-paste/core/box';
import { Checkbox } from '@twilio-paste/core/checkbox';
import { Label } from '@twilio-paste/core/label';
import { Option, Select } from '@twilio-paste/core/select';
import { MINUTES, saveSettings, useAlertSettings } from '../alerts';

const text = (m: number): string =>
  m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : `${m / 60} hours`;

/** Turns alerts on or off for this browser, and sets after how long a task counts as stuck. */
export const AlertSettings: React.FC = () => {
  const settings = useAlertSettings();
  return (
    <Box display="flex" alignItems="flex-end" columnGap="space60">
      <Box style={{ width: 200 }}>
        <Label htmlFor="alert-minutes">Alert me after</Label>
        <Select
          id="alert-minutes"
          value={String(settings.minutes)}
          disabled={!settings.on}
          onChange={(e) => saveSettings({ ...settings, minutes: Number(e.target.value) })}
        >
          {
            MINUTES.map((m) => (
              <Option key={m} value={String(m)}>
                {text(m)}
              </Option>
            )) as unknown as React.ReactElement
          }
        </Select>
      </Box>
      <Checkbox
        id="alert-on"
        checked={settings.on}
        onChange={(e) => saveSettings({ ...settings, on: e.target.checked })}
        helpText="Only in this browser, and only while Flex is open."
      >
        Tell me in Flex when a task has waited too long
      </Checkbox>
    </Box>
  );
};
