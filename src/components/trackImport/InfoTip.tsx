import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { IconButton, Tooltip } from '@mui/material';
import React, { ReactNode } from 'react';

/**
 * An (i) that holds the explanation a section would otherwise print in
 * full. Opens on hover, focus, or a tap (touch has no hover).
 */
export default function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip
      title={children}
      enterTouchDelay={0}
      leaveTouchDelay={8000}
      slotProps={{
        tooltip: {
          sx: {
            maxWidth: 360,
            fontSize: 13,
            lineHeight: 1.45,
            p: 1.25,
            // Solid: the default is translucent, and these sit over text
            bgcolor: '#2b2b2b',
            color: '#eee',
            border: '1px solid rgba(255,255,255,0.15)',
            boxShadow: 6
          }
        }
      }}
    >
      <IconButton size="small" aria-label={label} sx={{ ml: 0.5, p: 0.25, color: 'text.secondary' }}>
        <InfoOutlinedIcon sx={{ fontSize: 16 }} />
      </IconButton>
    </Tooltip>
  );
}
