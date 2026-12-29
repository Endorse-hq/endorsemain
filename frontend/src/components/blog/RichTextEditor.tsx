import React, { useCallback, useMemo, useRef, useState } from 'react';
import ReactQuill, { Quill } from 'react-quill-new';
import 'react-quill-new/dist/quill.snow.css';
import { INLINE_IMAGE, compressImage } from "@/lib/blogImage";
import { pastedHtml } from "@/lib/blogPaste";
import { toast } from "sonner";
import "@/lib/editorFonts";

// The matching .ql-font-* and .ql-size-* rules live in index.css, because published posts need them too.
const FONTS: { value: string; label: string; css: string }[] = [
  { value: 'arial', label: 'Arial', css: 'Arial, Helvetica, sans-serif' },
  { value: 'courier-new', label: 'Courier New', css: "'Courier New', Courier, monospace" },
  { value: 'georgia', label: 'Georgia', css: 'Georgia, serif' },
  { value: 'inter', label: 'Inter', css: "'Inter', sans-serif" },
  { value: 'playfair', label: 'Playfair Display', css: "'Playfair Display', serif" },
  { value: 'jakarta', label: 'Plus Jakarta Sans', css: "'Plus Jakarta Sans', sans-serif" },
  { value: 'times-new-roman', label: 'Times New Roman', css: "'Times New Roman', Times, serif" },
  { value: 'verdana', label: 'Verdana', css: 'Verdana, Geneva, sans-serif' },
];

// Quill.import() is typed as `unknown` for format paths; 'formats/font' is a
// ClassAttributor whose whitelist controls the allowed font values.
const Font = Quill.import('formats/font') as { whitelist: string[] };
// The last three are no longer offered, but older posts may use them.
Font.whitelist = [...FONTS.map((f) => f.value), 'sans-serif', 'serif', 'monospace'];
Quill.register('formats/font', Font as any, true);

const insertImages = async (quill: any, index: number, files: File[]) => {
  const toastId = toast.loading("Adding image...");
  try {
    for (const file of files) {
      const image = await compressImage(file, INLINE_IMAGE);
      quill.insertEmbed(index, 'image', image, 'user');
      const description = window.prompt("Describe this picture in a few words, for Google and for people who can't see it (optional)")?.trim();
      if (description) quill.formatText(index, 1, 'alt', description, 'user');
      index += 1;
    }
    quill.setSelection(index, 0);
    toast.success("Image added", { id: toastId });
  } catch (error) {
    console.error("Error adding image:", error);
    toast.error(error instanceof Error ? error.message : "Failed to add image", { id: toastId });
  }
};

const BaseVideo = Quill.import('formats/video') as any;

/** Quill saves a video as a plain link, so it wouldn't play in the published post. This keeps the player. */
class PlayableVideo extends BaseVideo {
  html() {
    return (this as any).domNode.outerHTML;
  }
}
Quill.register('formats/video', PlayableVideo as any, true);

const BaseClipboard = Quill.import('modules/clipboard') as any;

/** Tidies pasted content and turns Markdown and drawn tables into real ones. */
class BlogClipboard extends BaseClipboard {
  onPaste(range: { index: number; length: number }, { html, text }: { html?: string; text?: string }) {
    const formats = (this as any).quill.getFormat(range.index);
    // A table cell holds a single line, so anything pasted into one goes in as plain text.
    if (formats.table) return super.onPaste(range, { text: (text ?? "").trim().replace(/\s+/g, " ") });
    if (formats['code-block']) return super.onPaste(range, { html, text });
    return super.onPaste(range, { html: pastedHtml(html ?? "", text ?? "") ?? html, text });
  }
}
Quill.register('modules/clipboard', BlogClipboard as any, true);

const FORMATS = [
  'header', 'font', 'size',
  'bold', 'italic', 'underline', 'strike',
  'color', 'background',
  'list', 'indent', 'align', 'blockquote',
  'link', 'image', 'video', 'code-block', 'table'
];

const TABLE_ACTIONS = [
  { label: 'Add row', run: 'insertRowBelow' },
  { label: 'Add column', run: 'insertColumnRight' },
  { label: 'Delete row', run: 'deleteRow' },
  { label: 'Delete column', run: 'deleteColumn' },
  { label: 'Delete table', run: 'deleteTable' },
];

const fontPickerCss = FONTS.map(({ value, label, css }) => `
  .rich-text-editor .ql-snow .ql-picker.ql-font .ql-picker-label[data-value="${value}"]::before,
  .rich-text-editor .ql-snow .ql-picker.ql-font .ql-picker-item[data-value="${value}"]::before {
    content: '${label}';
    font-family: ${css};
  }`).join('');

interface RichTextEditorProps {
  value: string;
  /** `byUser` is false when the editor only tidied the text it was given. */
  onChange: (value: string, byUser: boolean) => void;
  placeholder?: string;
}

const RichTextEditor: React.FC<RichTextEditorProps> = ({ value, onChange, placeholder }) => {
  const quillRef = useRef<ReactQuill>(null);
  const [inTable, setInTable] = useState(false);

  const modules = useMemo(() => ({
    table: true,
    toolbar: {
      container: [
        [{ 'header': [2, 3, 4, false] }, { 'font': [false, ...FONTS.map((f) => f.value)] }, { 'size': ['small', false, 'large', 'huge'] }],
        ['bold', 'italic', 'underline', 'strike', { 'color': [] }, { 'background': [] }],
        [{ 'list': 'bullet' }, { 'list': 'ordered' }, { 'align': [] }, 'blockquote'],
        ['link', 'image', 'video', 'table', 'code-block'],
        ['clean']
      ],
      handlers: {
        image() {
          const quill = (this as any).quill;
          // Remember the cursor now: the file picker takes focus away from the editor.
          const index = quill.getSelection()?.index ?? quill.getLength() - 1;
          const input = document.createElement('input');
          input.type = 'file';
          input.accept = 'image/*';
          input.onchange = () => {
            if (input.files?.length) insertImages(quill, index, [input.files[0]]);
          };
          input.click();
        },
        table() {
          const quill = (this as any).quill;
          quill.focus();
          if (quill.getFormat().table) {
            toast.info("You're already in a table. Use the table buttons to add rows or columns.");
            return;
          }
          quill.getModule('table').insertTable(3, 3);
        }
      }
    },
    uploader: {
      mimetypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
      handler(range: { index: number }, files: File[]) {
        insertImages((this as any).quill, range.index, files);
      }
    }
  }), []);

  const refreshInTable = useCallback(() => {
    const quill = quillRef.current?.getEditor();
    const range = quill?.getSelection();
    // Losing focus (for example to a table button) keeps the last answer.
    if (quill && range) setInTable(!!quill.getFormat(range).table);
  }, []);

  const runTableAction = (action: string) => {
    const quill = quillRef.current?.getEditor();
    if (!quill) return;
    quill.focus();
    (quill.getModule('table') as any)[action]();
    refreshInTable();
  };

  return (
    <div className="rich-text-editor">
      <style>{`
        .rich-text-editor .ql-snow .ql-picker.ql-font { width: 160px; }
        .rich-text-editor .ql-snow .ql-picker.ql-font .ql-picker-label::before,
        .rich-text-editor .ql-snow .ql-picker.ql-font .ql-picker-item::before { content: 'Site font'; }
        ${fontPickerCss}
        .rich-text-editor .ql-snow .ql-picker.ql-font .ql-picker-options,
        .rich-text-editor .ql-snow .ql-picker.ql-header .ql-picker-options { max-height: 320px; overflow-y: auto; }
        .rich-text-editor .ql-snow .ql-picker.ql-header { width: 110px; }
        .rich-text-editor .ql-snow .ql-picker.ql-size { width: 86px; }

        .rich-text-editor .ql-container.ql-snow {
          min-height: 400px;
          border: none;
          background: transparent;
          font-family: inherit;
          font-size: inherit;
        }
        .rich-text-editor .ql-toolbar.ql-snow {
          border: 1px solid #e5e7eb;
          border-radius: 12px;
          background: #ffffff;
          position: sticky;
          top: 61px;
          z-index: 30;
          padding: 8px;
          font-family: inherit;
        }
        .rich-text-editor .ql-toolbar.ql-snow .ql-formats { margin: 2px 10px 2px 0; }
        .rich-text-editor .ql-editor.ql-blank::before { color: #b3b3b1; font-style: normal; left: 0; }
        .rich-text-editor .ql-editor { line-height: inherit; padding: 1.5rem 0; overflow-y: visible; }
        /* The editor removes spacing between paragraphs and shrinks headings. These match the published post. */
        .rich-text-editor .ql-editor p { margin: 1.2em 0; }
        .rich-text-editor .ql-editor > :first-child { margin-top: 0; }
        .rich-text-editor .ql-editor h1, .rich-text-editor .ql-editor h2 { font-size: 1.8em; line-height: 1.11; margin: 1.56em 0 0.89em; }
        .rich-text-editor .ql-editor h3 { font-size: 1.5em; line-height: 1.33; margin: 1.6em 0 0.67em; }
        .rich-text-editor .ql-editor h4 { font-size: 1em; line-height: 1.6; margin: 1.8em 0 0.6em; }
        .rich-text-editor .ql-editor ol { margin: 1.2em 0; padding: 0; }
        .rich-text-editor .ql-editor li { margin: 0.6em 0; }
        .rich-text-editor .ql-editor blockquote { margin: 1.6em 0; padding-left: 1.07em; }
      `}</style>
      <ReactQuill
        ref={quillRef}
        theme="snow"
        value={value}
        onChange={(html, _delta, source) => { onChange(html, source === 'user'); refreshInTable(); }}
        onChangeSelection={refreshInTable}
        modules={modules}
        formats={FORMATS}
        placeholder={placeholder}
      />
      {inTable && (
        <div role="toolbar" aria-label="Table" className="not-prose sticky bottom-4 z-30 mx-auto flex w-fit max-w-full flex-wrap justify-center gap-1 rounded-xl border bg-white p-1.5 shadow-lg">
          {TABLE_ACTIONS.map(({ label, run }) => (
            <button
              key={run}
              type="button"
              // Keeps the cursor in the table while the button is clicked.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => runTableAction(run)}
              className={`rounded-lg px-3 py-2 text-sm font-medium ${run.startsWith('delete') ? 'text-red-600 hover:bg-red-50' : 'text-[#0A66C2] hover:bg-[#0A66C2]/5'}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default RichTextEditor;
