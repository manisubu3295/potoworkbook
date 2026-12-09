'use client';
import { Camera, CheckSquare, FileCheck2, ListChecks } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button, Modal } from './ui';

const STEPS = [
  { icon: Camera, title: 'Scan the bill', body: 'Tap "Scan bill". Take a photo or choose the PDF the site sent. Pick the district and site once; we remember them.' },
  { icon: ListChecks, title: 'Check what we read', body: 'Fields that need a look are outlined in amber. Everything else is quiet. Fix anything, or tap "Accept all clean fields".' },
  { icon: FileCheck2, title: 'Create the PO or WO', body: 'One tap carries the vendor, site, lines and GST into a draft order. Every field stays editable.' },
  { icon: CheckSquare, title: 'Approve and export', body: 'An Admin approves; the district-wise number is given then. Export the whole purchase file as one PDF.' },
];

/** Short first-login tour. */
export function Tour() {
  const { refresh } = useSession();
  const [i, setI] = useState(0);
  const [open, setOpen] = useState(true);
  const finish = async () => {
    setOpen(false);
    await api('/auth/me', { method: 'PATCH', json: { tourDone: true } }).catch(() => undefined);
    refresh();
  };
  const s = STEPS[i];
  return (
    <Modal
      open={open}
      onClose={finish}
      title={`Quick tour · ${i + 1} of ${STEPS.length}`}
      footer={
        <>
          <Button variant="ghost" onClick={finish}>
            Skip
          </Button>
          {i < STEPS.length - 1 ? <Button onClick={() => setI(i + 1)}>Next</Button> : <Button onClick={finish}>Start</Button>}
        </>
      }
    >
      <div className="flex flex-col items-center py-4 text-center">
        <div className="mb-4 rounded-2xl bg-navy-50 p-4 text-navy-700">
          <s.icon className="h-8 w-8" />
        </div>
        <p className="text-lg font-semibold">{s.title}</p>
        <p className="mt-2 max-w-sm text-sm text-ink-soft">{s.body}</p>
      </div>
    </Modal>
  );
}
