import { useState } from 'react';
import { NO_BROWSER } from '@e2e-studio/steps';

/** Spec §7: shown wherever a run, crawl or recording failed because no browser could start. */
export function DownloadBrowser({ error }: { error?: string | null }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (!error?.includes(NO_BROWSER)) return null;

  async function download() {
    setBusy(true);
    setNote(null);
    try {
      await window.e2e.browser.install();
      setNote('Browser downloaded. Try again.');
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="banner" role="group" aria-label="Missing browser">
      <span>No browser was found for running tests.</span>
      <button className="primary" disabled={busy} onClick={() => void download()}>
        {busy ? 'Downloading…' : 'Download browser'}
      </button>
      {note && <span>{note}</span>}
    </div>
  );
}
