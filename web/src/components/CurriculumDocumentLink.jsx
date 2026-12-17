import React, { useState } from 'react';
import { downloadCurriculumDocument } from '../api';

export default function CurriculumDocumentLink({ document, lessonId, ownerToken, onError }) {
  const [busy, setBusy] = useState(false);
  if (!ownerToken && document.file_url && !document.file_url.startsWith('/curriculum/')) {
    return <a href={document.file_url} target="_blank" rel="noreferrer">{document.file_name}</a>;
  }
  return <button type="button" className="eg-owner-school-edit" disabled={busy} onClick={async () => {
    setBusy(true);
    try { await downloadCurriculumDocument(lessonId, document.id, document.file_name, ownerToken); }
    catch (error) { onError(error.message); }
    finally { setBusy(false); }
  }}>{busy ? 'Downloading…' : document.file_name}</button>;
}
