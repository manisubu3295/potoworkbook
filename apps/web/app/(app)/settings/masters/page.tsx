'use client';
import clsx from 'clsx';
import Link from 'next/link';
import { useState } from 'react';
import useSWR from 'swr';
import { api, fetcher } from '@/lib/api';
import { useSession } from '@/lib/session';
import { CrudSection } from '@/components/CrudSection';
import { useToast } from '@/components/toast';
import { Button, Input, PageHeader } from '@/components/ui';

const TABS = ['Sites', 'Vendors', 'Items', 'Units and tax', 'Organisation'] as const;

export default function MastersPage() {
  const { can, me } = useSession();
  const [tab, setTab] = useState<(typeof TABS)[number]>('Sites');
  const { data: districts } = useSWR<any[]>('/districts', fetcher);
  const districtOptions = (districts ?? []).map((d) => ({ value: d.id, label: `${d.name} (${d.code})` }));

  return (
    <div className="animate-fadeUp">
      <PageHeader title="Masters" back={<Link href="/settings" className="mb-1 inline-block text-sm text-navy-700">← Settings</Link>} />
      <div role="tablist" className="-mx-4 mb-5 flex gap-1 overflow-x-auto border-b border-line px-4">
        {TABS.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={clsx('min-h-[44px] whitespace-nowrap border-b-2 px-3 text-sm font-medium', tab === t ? 'border-navy-800 text-navy-800' : 'border-transparent text-ink-muted')}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === 'Sites' && (
        <CrudSection
          title="Sites"
          listUrl="/sites?all=1"
          createUrl="/sites"
          updateUrl={(r) => `/sites/${r.id}`}
          canEdit={can('masters')}
          emptyBody="Add the building sites for each district. Staff pick them when uploading a bill."
          defaults={{ active: true, districtId: me?.prefs?.lastDistrictId }}
          rowTitle={(r) => (r.code ? `${r.name} (${r.code})` : r.name)}
          rowSubtitle={(r) => `${r.district?.name ?? ''}${r.code ? '' : ' · no site code'}${r.active ? '' : ' · inactive'}`}
          fields={[
            { key: 'name', label: 'Site name', required: true, wide: true, help: 'Example: AV School, Nagercoil – Block B' },
            { key: 'districtId', label: 'District', type: 'select', options: districtOptions, required: true, wide: true },
            { key: 'code', label: 'Site code', help: "2 or 3 letters, printed in this site's PO, WO and indent numbers, e.g. AVKK/01/26-27. Leave empty to use the district code. Changing it renumbers this site's existing orders with the new code." },
            { key: 'address', label: 'Address', type: 'textarea' },
            { key: 'contact', label: 'Contact person / phone' },
            { key: 'active', label: 'Active', type: 'checkbox' },
          ]}
        />
      )}

      {tab === 'Vendors' && (
        <CrudSection
          title="Vendors"
          listUrl="/vendors"
          createUrl="/vendors"
          updateUrl={(r) => `/vendors/${r.id}`}
          canEdit={can('createDraft')}
          emptyBody="Vendors are suggested automatically when a bill is read. You can also add them here."
          defaults={{ active: true }}
          rowTitle={(r) => r.name}
          rowSubtitle={(r) => [r.gstin, r.phone].filter(Boolean).join(' · ') || 'No GSTIN'}
          fields={[
            { key: 'name', label: 'Vendor name', required: true, wide: true },
            { key: 'gstin', label: 'GSTIN', help: '15 characters, e.g. 33ABCDE1234F1Z5. Duplicates are blocked.' },
            { key: 'stateCode', label: 'State code', help: 'Filled from GSTIN' },
            { key: 'address', label: 'Address', type: 'textarea' },
            { key: 'phone', label: 'Phone' },
            { key: 'email', label: 'Email' },
            { key: 'bankName', label: 'Bank name' },
            { key: 'bankAccount', label: 'Account number' },
            { key: 'bankIfsc', label: 'IFSC' },
          ]}
        />
      )}

      {tab === 'Items' && (
        <CrudSection
          title="Items"
          listUrl="/items"
          createUrl="/items"
          updateUrl={(r) => `/items/${r.id}`}
          canEdit={can('masters')}
          canCreate={can('createDraft')}
          emptyBody="Optional. Items here are suggested while typing lines, with HSN, unit and GST rate filled in."
          rowTitle={(r) => r.description}
          rowSubtitle={(r) => [r.hsn && `HSN ${r.hsn}`, r.unit, r.gstRate != null && `${Number(r.gstRate)}% GST`, r.category].filter(Boolean).join(' · ')}
          fields={[
            { key: 'description', label: 'Description', required: true, wide: true },
            { key: 'hsn', label: 'HSN / SAC' },
            { key: 'unit', label: 'Default unit', help: 'NOS, MTR, KG, CFT…' },
            { key: 'gstRate', label: 'Default GST %', type: 'number' },
            { key: 'category', label: 'Category', help: 'Example: Electrical, Plumbing, Civil' },
          ]}
        />
      )}

      {tab === 'Units and tax' && <UnitsAndTax canEdit={can('masters')} />}

      {tab === 'Organisation' && (
        <CrudSection
          title="Organisations"
          listUrl="/entities"
          createUrl="/entities"
          updateUrl={(r) => `/entities/${r.id}`}
          canEdit={can('manageDistricts')}
          emptyBody="Add the organisation that issues POs."
          rowTitle={(r) => `${r.name} (${r.shortCode})`}
          rowSubtitle={(r) => `PO ${r.poPattern} · WO ${r.woPattern}`}
          fields={[
            { key: 'name', label: 'Name', required: true, wide: true },
            { key: 'shortCode', label: 'Short code', required: true, help: 'Used in numbers. Example: AV' },
            { key: 'gstin', label: 'GSTIN' },
            { key: 'trustLine', label: 'Trust line', wide: true, help: 'Example: Managed by Mata Amritanandamayi Math' },
            { key: 'address', label: 'Address', type: 'textarea' },
            { key: 'signatory', label: 'Signatory' },
            { key: 'stateCode', label: 'State code' },
            { key: 'poPattern', label: 'PO number pattern', wide: true, help: 'Tokens: {ENTITY} {DISTRICT} {TYPE} {FY} {YYYY} {YY} {MM} {SEQ} {SEP}. Changes apply to new POs only.' },
            { key: 'woPattern', label: 'WO number pattern', wide: true },
            { key: 'estPattern', label: 'Quotation number pattern', wide: true },
            { key: 'separator', label: 'Separator for {SEP}', help: '/ or - or leave empty' },
          ]}
        />
      )}
    </div>
  );
}

function UnitsAndTax({ canEdit }: { canEdit: boolean }) {
  const toast = useToast();
  const { data: units, mutate: mu } = useSWR<{ code: string; name: string }[]>('/units', fetcher);
  const { data: rates, mutate: mr } = useSWR<number[]>('/tax-rates', fetcher);
  const [unit, setUnit] = useState({ code: '', name: '' });
  const [rate, setRate] = useState('');
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <section className="card p-4">
        <h2 className="h-section mb-3">Units</h2>
        <div className="mb-3 flex flex-wrap gap-2">
          {units?.map((u) => (
            <span key={u.code} className="chip bg-navy-50 text-navy-800" title={u.name}>
              {u.code}
              {canEdit && (
                <button
                  aria-label={`Remove ${u.code}`}
                  className="ml-1 text-ink-muted"
                  onClick={async () => {
                    await api(`/units/${u.code}`, { method: 'PUT', json: { active: false } });
                    mu();
                    toast.ok(`${u.code} removed`, { undo: async () => { await api(`/units/${u.code}`, { method: 'PUT', json: { active: true } }); mu(); } });
                  }}
                >
                  ×
                </button>
              )}
            </span>
          ))}
        </div>
        {canEdit && (
          <div className="flex gap-2">
            <Input placeholder="Code (e.g. BOX)" value={unit.code} onChange={(e) => setUnit({ ...unit, code: e.target.value.toUpperCase() })} className="w-32" />
            <Input placeholder="Name" value={unit.name} onChange={(e) => setUnit({ ...unit, name: e.target.value })} />
            <Button
              variant="secondary"
              disabled={!unit.code}
              onClick={async () => {
                await api(`/units/${unit.code}`, { method: 'PUT', json: { name: unit.name || unit.code, active: true } }).catch(toast.error);
                setUnit({ code: '', name: '' });
                mu();
              }}
            >
              Add
            </Button>
          </div>
        )}
      </section>
      <section className="card p-4">
        <h2 className="h-section mb-3">GST rates</h2>
        <div className="mb-3 flex flex-wrap gap-2">
          {rates?.map((r) => (
            <span key={r} className="chip bg-navy-50 text-navy-800">
              {r}%
            </span>
          ))}
        </div>
        {canEdit && (
          <div className="flex gap-2">
            <Input placeholder="Rate %" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} className="w-32" />
            <Button
              variant="secondary"
              disabled={!rate}
              onClick={async () => {
                await api(`/tax-rates/${Number(rate)}`, { method: 'PUT', json: { active: true } }).catch(toast.error);
                setRate('');
                mr();
              }}
            >
              Add
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}
