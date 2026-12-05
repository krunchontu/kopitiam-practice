import { useEffect, useRef } from 'react';

export interface TranscriptEntry {
  id: string;
  speaker: 'you' | 'uncle';
  text: string;
}

interface TranscriptPanelProps {
  entries: TranscriptEntry[];
}

export function TranscriptPanel({ entries }: TranscriptPanelProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [entries]);

  return (
    <section className="transcript-panel" aria-label="Live transcript">
      <h2 className="panel-heading">Live Transcript</h2>
      <div
        className={`transcript-list ${entries.length === 0 ? 'transcript-list-empty' : ''}`}
        data-testid="transcript-list"
      >
        {entries.length === 0 ? (
          <p className="transcript-empty">
            Press <strong>Talk to Uncle</strong> to start your kopitiam order.
          </p>
        ) : (
          entries.map((entry) => (
            <div
              key={entry.id}
              className={`transcript-row transcript-${entry.speaker}`}
            >
              <span className="transcript-speaker">
                {entry.speaker === 'you' ? 'You:' : 'Uncle:'}
              </span>
              <span className="transcript-text">{entry.text}</span>
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>
    </section>
  );
}
