'use client';
import { Camera, CheckSquare, FileCheck2, ListChecks } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button, Modal } from './ui';

const STEPS = [
  { icon: Camera, title: 'Add the bill', body: 'Pick the site, then take a photo of the bill or choose the PDF.' },
  { icon: ListChecks, title: 'Check it', body: 'Anything we were unsure of is marked in orange. Correct it if needed and save.' },
  { icon: FileCheck2, title: 'Estimate, then order', body: 'Make the internal estimate from the bill, then the PO or WO. You can change any line.' },
  { icon: CheckSquare, title: 'Approve and download', body: 'Once approved, the order gets its number. Download everything as one PDF or one Excel.' },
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
