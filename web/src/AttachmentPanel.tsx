import { useState } from 'react';
import { ACCEPTED_ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES, type Attachment } from '@balancio/shared';
import { api } from './api';

export function AttachmentPanel({ token, ledgerId, transactionId, canWrite }: { token: string; ledgerId: string; transactionId: string; canWrite: boolean }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Attachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const reload = async () => setItems(await api.attachments(token, ledgerId, transactionId));
  const run = async (task: () => Promise<void>) => { setError(''); setBusy(true); try { await task(); } catch (e) { setError(e instanceof Error ? e.message : 'Attachment request failed'); } finally { setBusy(false); } };
  const toggle = () => { if (open) setOpen(false); else run(async () => { await reload(); setOpen(true); }); };
  const upload = (file?: File) => { if (!file) return; run(async () => {
    if (file.size > MAX_ATTACHMENT_BYTES) throw new Error('File exceeds 10 MB limit');
    if (!ACCEPTED_ATTACHMENT_TYPES.includes(file.type as typeof ACCEPTED_ATTACHMENT_TYPES[number])) throw new Error('Unsupported file type');
    await api.uploadAttachment(token, ledgerId, transactionId, file); await reload();
  }); };
  const view = (item: Attachment) => {
    const tab = window.open('about:blank', '_blank');
    run(async () => {
      try {
        const { url } = await api.attachmentUrl(token, ledgerId, transactionId, item.id);
        if (tab) { tab.opener = null; tab.location.href = url; } else window.location.href = url;
      } catch (error) { tab?.close(); throw error; }
    });
  };
  const remove = (item: Attachment) => { if (!confirm(`Delete ${item.fileName}?`)) return; run(async () => { await api.deleteAttachment(token, ledgerId, transactionId, item.id); await reload(); }); };
  return <div className="attachment-panel"><button className="attachment-toggle" onClick={toggle} disabled={busy}>{open ? 'Hide files' : '📎 Attachments'}</button>
    {open && <div className="attachment-list">{items.map(item => <div className="attachment-item" key={item.id}><span>{item.contentType.startsWith('image/') ? '🖼️' : '📄'}</span><button onClick={() => view(item)} disabled={busy}>{item.fileName}</button><small>{(item.sizeBytes / 1024).toFixed(0)} KB</small>{canWrite && <button onClick={() => remove(item)} disabled={busy}>Delete</button>}</div>)}
      {!items.length && <small>No files attached.</small>}
      {canWrite && <label className="attachment-upload">Upload image or file<input type="file" accept={ACCEPTED_ATTACHMENT_TYPES.join(',')} disabled={busy} onChange={e => { upload(e.target.files?.[0]); e.target.value = ''; }}/></label>}
    </div>}{error && <div className="attachment-error" role="alert">{error}</div>}</div>;
}
