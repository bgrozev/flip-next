import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/DeleteOutline';
import { Button, IconButton, Stack, Tooltip } from '@mui/material';
import React from 'react';

import { useUnits } from '../../hooks';
import { IWindRow } from '../../types';
import NumberField from '../NumberField';

/**
 * The wind by height, typed in. It starts as a copy of the best wind the
 * dialog had (measured on the ride up, filled from the forecast), so the
 * usual edit is a correction to one or two rows rather than a table typed
 * from nothing.
 */

interface ManualWindTableProps {
  rows: IWindRow[];
  onChange: (rows: IWindRow[]) => void;
  /** Put the rows back to what they were seeded from. */
  onReset?: () => void;
}

const MAX_ALT_FT = 40000;
const MAX_SPEED_KTS = 80;

export default function ManualWindTable({ rows, onChange, onReset }: ManualWindTableProps) {
  const { formatAltitude, parseAltitude, formatWindSpeed, parseWindSpeed, altitudeLabel, windSpeedLabel } = useUnits();

  const update = (i: number, patch: Partial<IWindRow>) => {
    onChange(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  };
  const add = () => {
    const last = rows[rows.length - 1];

    onChange([...rows, last ? { ...last, altFt: last.altFt + 1000 } : { altFt: 0, direction: 0, speedKts: 0 }]);
  };

  return (
    <Stack spacing={1.25} sx={{ mt: 1.5 }}>
      {rows.map((row, i) => (
        // Index keys: rows have no identity of their own, and re-keying by
        // altitude would drop focus while the altitude is typed
        // eslint-disable-next-line react/no-array-index-key
        <Stack key={i} direction="row" spacing={1} alignItems="center">
          <NumberField
            label="Height"
            unit={altitudeLabel}
            value={Math.round(formatAltitude(row.altFt).value)}
            limits={{ min: 0, max: Math.round(formatAltitude(MAX_ALT_FT).value) }}
            step={100}
            onChange={v => update(i, { altFt: parseAltitude(v) })}
            fullWidth
          />
          <NumberField
            label="From"
            unit="°"
            value={Math.round(row.direction)}
            wrap={360}
            onChange={v => update(i, { direction: v })}
            fullWidth
          />
          <NumberField
            label="Speed"
            unit={windSpeedLabel}
            value={Math.round(formatWindSpeed(row.speedKts).value)}
            limits={{ min: 0, max: Math.round(formatWindSpeed(MAX_SPEED_KTS).value) }}
            onChange={v => update(i, { speedKts: parseWindSpeed(v) })}
            fullWidth
          />
          <Tooltip title="Remove this height">
            <span>
              <IconButton
                size="small"
                aria-label={`Remove the wind at row ${i + 1}`}
                disabled={rows.length <= 1}
                onClick={() => onChange(rows.filter((_, k) => k !== i))}
              >
                <DeleteIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        </Stack>
      ))}
      <Stack direction="row" spacing={1}>
        <Button size="small" startIcon={<AddIcon />} onClick={add}>Add a height</Button>
        {onReset && <Button size="small" onClick={onReset}>Start again from the detected wind</Button>}
      </Stack>
    </Stack>
  );
}
