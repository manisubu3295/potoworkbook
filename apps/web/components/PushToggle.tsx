'use client';
import { BellRing } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui';

const b64ToBytes = (b64: string) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

/** Turn phone / browser notifications on or off for this device (bill read, order waiting, order approved). */
export function PushToggle() {
  const toast = useToast();
  const [state, setState] = useState<'loading' | 'unsupported' | 'off-server' | 'blocked' | 'on' | 'off'>('loading');
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return setState('unsupported');
      const { publicKey } = await api<{ publicKey: string | null }>('/notifications/push-key');
      if (!publicKey) return setState('off-server');
      setKey(publicKey);
      if (Notification.permission === 'denied') return setState('blocked');
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      setState(sub ? 'on' : 'off');
    })().catch(() => setState('unsupported'));
  }, []);

  const turnOn = async () => {
    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') return setState(perm === 'denied' ? 'blocked' : 'off');
      const reg = (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register('/sw.js'));
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key!) });
      await api('/notifications/push/subscribe', { method: 'POST', json: sub.toJSON() });
      setState('on');
      toast.ok('Notifications are on for this device');
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  const turnOff = async () => {
    setBusy(true);
    try {
      const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
      if (sub) {
        await api('/notifications/push/unsubscribe', { method: 'POST', json: { endpoint: sub.endpoint } });
        await sub.unsubscribe();
      }
      setState('off');
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  const text = {
    loading: 'Checking…',
    unsupported: 'This browser cannot show notifications. On iPhone, add the app to the Home Screen first.',
    'off-server': 'Not set up on this server yet. Ask the administrator to add the push keys.',
    blocked: 'Notifications are blocked for this site. Allow them in the browser settings, then come back.',
    on: 'On for this device. You will be told when a bill is read, an order is waiting for approval, and an order is approved.',
    off: 'Get a notification on this device when a bill is read, an order is waiting for approval, or an order is approved.',
  }[state];
  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-muted">{text}</p>
      {state === 'off' && (
        <Button loading={busy} onClick={turnOn}>
          <BellRing className="h-4 w-4" /> Turn on notifications
        </Button>
      )}
      {state === 'on' && (
        <Button variant="secondary" loading={busy} onClick={turnOff}>
          Turn off on this device
        </Button>
      )}
    </div>
  );
}
