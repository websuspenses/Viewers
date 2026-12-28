import React, { useState } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Button from '@mui/material/Button';
import Collapse from '@mui/material/Collapse';
import CircularProgress from '@mui/material/CircularProgress';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import DoNotDisturbOnOutlinedIcon from '@mui/icons-material/DoNotDisturbOnOutlined';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';

export type StatusTone = 'progress' | 'info' | 'success' | 'cancelled' | 'error';

const TONES: Record<StatusTone, { accent: string; bg: string; title: string }> = {
  progress: { accent: '#2db4d3', bg: 'rgba(45, 180, 211, 0.08)', title: '#dff6ff' },
  info: { accent: '#5fa8c4', bg: 'rgba(95, 168, 196, 0.08)', title: '#dff6ff' },
  success: { accent: '#21b59b', bg: 'rgba(33, 181, 155, 0.08)', title: '#d6f7ee' },
  cancelled: { accent: '#e0a44a', bg: 'rgba(224, 164, 74, 0.08)', title: '#fbe7c6' },
  error: { accent: '#ff8f7a', bg: 'rgba(255, 143, 122, 0.08)', title: '#ffd9d1' },
};

function ToneIcon({ tone }: { tone: StatusTone }) {
  const sx = { fontSize: 22, color: TONES[tone].accent };
  if (tone === 'progress') {
    return (
      <CircularProgress
        size={19}
        thickness={5}
        sx={{ color: TONES.progress.accent, margin: '1.5px' }}
      />
    );
  }
  if (tone === 'error') {
    return <ErrorOutlineIcon sx={sx} />;
  }
  if (tone === 'cancelled') {
    return <DoNotDisturbOnOutlinedIcon sx={sx} />;
  }
  if (tone === 'success') {
    return <CheckCircleIcon sx={sx} />;
  }
  return <InfoOutlinedIcon sx={sx} />;
}

/**
 * One card for the study's AI state when there is no report to show (running,
 * waiting, failed, cancelled): a title, one plain sentence, the raw error
 * behind "Technical details", and the actions on their own row under the text.
 * Before (2026-12-28), the actions sat inside an MUI Alert beside the message:
 * a long error with a URL in it squeezed them into a column, and the head
 * injury box appeared both there and in the footer.
 */
export default function AiStatusCard({
  tone,
  title,
  message,
  details,
  note,
  actions,
}: {
  tone: StatusTone;
  title: string;
  message?: React.ReactNode;
  details?: string;
  note?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const colours = TONES[tone];

  return (
    <Box
      role={tone === 'error' ? 'alert' : 'status'}
      sx={{
        border: '1px solid rgba(255,255,255,0.1)',
        borderLeft: `4px solid ${colours.accent}`,
        borderRadius: '8px',
        background: colours.bg,
        padding: '14px 16px',
        minWidth: 0,
      }}
    >
      <Stack
        direction="row"
        spacing={1.5}
        alignItems="flex-start"
      >
        <Box sx={{ lineHeight: 0, paddingTop: '1px', flexShrink: 0 }}>
          <ToneIcon tone={tone} />
        </Box>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Box sx={{ fontSize: 15, fontWeight: 800, color: colours.title }}>{title}</Box>
          {message && (
            <Box
              sx={{
                marginTop: '4px',
                color: '#c4dde5',
                fontSize: 13,
                lineHeight: 1.5,
                overflowWrap: 'anywhere',
              }}
            >
              {message}
            </Box>
          )}
          {details && (
            <>
              <Button
                size="small"
                onClick={() => setShowDetails(value => !value)}
                endIcon={
                  <ExpandMoreIcon
                    sx={{
                      transform: showDetails ? 'rotate(180deg)' : 'none',
                      transition: 'transform 150ms',
                    }}
                  />
                }
                aria-expanded={showDetails}
                sx={{
                  marginTop: '6px',
                  padding: '0 4px',
                  minWidth: 0,
                  color: '#8fb6c2',
                  fontSize: 12,
                  textTransform: 'none',
                }}
              >
                {showDetails ? 'Hide technical details' : 'Technical details'}
              </Button>
              <Collapse in={showDetails}>
                <Box
                  component="pre"
                  sx={{
                    margin: '6px 0 0',
                    padding: '8px 10px',
                    borderRadius: '6px',
                    background: 'rgba(0,0,0,0.3)',
                    color: '#a9c6cf',
                    fontSize: 11.5,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    maxHeight: 160,
                    overflowY: 'auto',
                  }}
                >
                  {details}
                </Box>
              </Collapse>
            </>
          )}
          {actions && (
            <Stack
              direction="row"
              alignItems="center"
              flexWrap="wrap"
              useFlexGap
              spacing={1}
              sx={{ marginTop: '12px' }}
            >
              {actions}
            </Stack>
          )}
          {note && <Box sx={{ marginTop: '10px', color: '#7f9ea9', fontSize: 12 }}>{note}</Box>}
        </Box>
      </Stack>
    </Box>
  );
}
