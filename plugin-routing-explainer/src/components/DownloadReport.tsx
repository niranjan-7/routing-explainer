import * as React from 'react';
import { Box } from '@twilio-paste/core/box';
import { Button } from '@twilio-paste/core/button';
import { Checkbox } from '@twilio-paste/core/checkbox';
import { Label } from '@twilio-paste/core/label';
import { Option, Select } from '@twilio-paste/core/select';
import { makeDownload, saveFile, type Exportable, type Format } from '../export';

/** Saves what is on screen as a file. Names are left out unless asked for. */
export const DownloadReport: React.FC<{ of: Exportable }> = ({ of }) => {
  const [format, setFormat] = React.useState<Format>('md');
  const [withoutNames, setWithoutNames] = React.useState(true);
  return (
    <Box display="flex" alignItems="flex-end" columnGap="space50" rowGap="space30" flexWrap="wrap">
      <Box>
        <Label htmlFor="download-format">Download as</Label>
        <Select
          id="download-format"
          value={format}
          onChange={(e) => setFormat(e.target.value as Format)}
        >
          <Option value="md">Markdown</Option>
          <Option value="html">Web page (HTML)</Option>
          <Option value="json">Data (JSON)</Option>
        </Select>
      </Box>
      <Button variant="secondary" onClick={() => saveFile(makeDownload(of, format, withoutNames))}>
        Download
      </Button>
      <Box paddingBottom="space30">
        <Checkbox
          id="download-hide-names"
          checked={withoutNames}
          onChange={(e) => setWithoutNames(e.target.checked)}
        >
          Hide worker names
        </Checkbox>
      </Box>
    </Box>
  );
};
