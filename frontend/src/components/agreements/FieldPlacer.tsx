import { useMemo, useState } from 'react';
import { PDFViewer, type PlacedItem } from '@/components/esign/PDFViewer';
import type { AssignedField } from './documentTracking';

export type FieldType = AssignedField['type'];

/** A field being placed. `signerKey` is the row it belongs to in the send form. */
export interface DraftField extends PlacedItem {
  signerKey: string;
  fieldType: FieldType;
}

const FIELDS: { type: FieldType; label: string; width: number; height: number }[] = [
  { type: 'signature', label: 'Signature', width: 200, height: 80 },
  { type: 'initials', label: 'Initials', width: 100, height: 80 },
  { type: 'date', label: 'Date', width: 120, height: 28 },
  { type: 'name', label: 'Name', width: 160, height: 28 },
  { type: 'text', label: 'Text', width: 160, height: 28 },
];

// Dark enough to read on white, and told apart by the name on each field as well as the colour.
const COLOURS = ['#0A66C2', '#B45309', '#047857', '#7C3AED', '#BE123C', '#0E7490', '#4D7C0F', '#A21CAF', '#334155', '#C2410C'];
export const signerColour = (index: number) => COLOURS[index % COLOURS.length];

const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The box drawn on the page where a field will go. */
export const fieldBox = (type: FieldType, title: string, colour: string) => {
  const { label, width, height } = FIELDS.find((f) => f.type === type)!;
  const size = height > 40 ? 15 : 13;
  const chars = Math.floor(width / (size * 0.58));
  const fit = (s: string) => escapeXml(s.length > chars ? `${s.slice(0, chars - 1)}…` : s);
  const line = (s: string, y: number, weight: number) => `<text x="${width / 2}" y="${y}" text-anchor="middle" font-family="Arial, sans-serif" font-size="${size}" font-weight="${weight}" fill="${colour}">${fit(s)}</text>`;
  const text = height > 40 ? line(title, 34, 700) + line(label, 56, 400) : line(title ? `${title}: ${label}` : label, 19, 700);
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="5" fill="${colour}" fill-opacity="0.1" stroke="${colour}" stroke-width="2" stroke-dasharray="6 3"/>${text}</svg>`
  )}`;
};

interface FieldPlacerProps {
  file: File;
  signers: { key: string; label: string }[];
  fields: DraftField[];
  onChange: (update: (fields: DraftField[]) => DraftField[]) => void;
}

/** Lets the sender choose where each person signs. */
export const FieldPlacer = ({ file, signers, fields, onChange }: FieldPlacerProps) => {
  const [signerKey, setSignerKey] = useState(signers[0]?.key);
  const [fieldType, setFieldType] = useState<FieldType | null>('signature');
  const index = Math.max(0, signers.findIndex((s) => s.key === signerKey));
  const signer = signers[index];

  // Redrawn from the current names and order, so a renamed signer's fields follow.
  const items = useMemo(
    () => fields.map((f) => {
      const i = signers.findIndex((s) => s.key === f.signerKey);
      return { ...f, data: fieldBox(f.fieldType, signers[i]?.label ?? '', signerColour(Math.max(0, i))) };
    }),
    [fields, signers]
  );

  return (
    <div className="space-y-3">
      {/* Stays in view while scrolling down the page to place a field. */}
      <div className="sticky top-0 z-[60] space-y-3 border-b border-slate-100 bg-white pb-3">
      <div>
        <p className="mb-1.5 text-sm font-medium text-slate-800">Who is this field for?</p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Signer">
          {signers.map((s, i) => {
            const count = fields.filter((f) => f.signerKey === s.key).length;
            const active = i === index;
            return (
              <button
                key={s.key}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => {
                  setSignerKey(s.key);
                  setFieldType((t) => t ?? 'signature');
                }}
                className={`flex min-h-[40px] max-w-full items-center gap-2 rounded-full border-2 px-3 text-sm font-semibold ${active ? 'bg-white' : 'border-slate-200 text-slate-600'}`}
                style={active ? { borderColor: signerColour(i), color: signerColour(i) } : undefined}
              >
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: signerColour(i) }} />
                <span className="truncate">{s.label}</span>
                <span className="text-xs font-normal">{count}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Field">
        {FIELDS.map((f) => (
          <button
            key={f.type}
            type="button"
            aria-pressed={fieldType === f.type}
            onClick={() => setFieldType(f.type)}
            className={`min-h-[40px] rounded-md border px-3 text-sm font-medium ${fieldType === f.type ? 'border-[#0A66C2] bg-[#0A66C2] text-white' : 'border-slate-300 text-slate-700 hover:bg-slate-50'}`}
          >
            {f.label}
          </button>
        ))}
      </div>
      <p className="text-xs text-slate-500">
        {fieldType ? 'Tap the page to place it. ' : 'Pick a field to place. '}Drag a field to move it, or select it to resize or delete it.
      </p>
      </div>
      <PDFViewer
        file={file}
        activeStamp={fieldType && signer ? { type: 'stamp', data: fieldBox(fieldType, signer.label, signerColour(index)) } : null}
        placedItems={items}
        onItemPlace={(item) => {
          if (!fieldType || !signer) return;
          onChange((prev) => [...prev, { ...item, id: Math.random().toString(36).slice(2), signerKey: signer.key, fieldType }]);
          setFieldType(null);
        }}
        onItemUpdate={(id, updates) => onChange((prev) => prev.map((f) => (f.id === id ? { ...f, ...updates } : f)))}
        onItemDelete={(id) => onChange((prev) => prev.filter((f) => f.id !== id))}
      />
    </div>
  );
};
