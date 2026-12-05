import { useState, type FormEvent } from 'react';
import type { SessionStatus } from '../../shared/protocol.js';

export interface TestResultRow {
  id: number;
  input: string;
  uncleReply: string;
  cardShown: boolean;
  orderOnCard: string;
}

interface TestModePanelProps {
  status: SessionStatus;
  teachingTarget: string | null;
  results: TestResultRow[];
  onConnectTextSession: () => void;
  onSendTypedInput: (text: string) => void;
  onClearResults: () => void;
}

export function TestModePanel({
  status,
  teachingTarget,
  results,
  onConnectTextSession,
  onSendTypedInput,
  onClearResults,
}: TestModePanelProps) {
  const [input, setInput] = useState('');
  const [copied, setCopied] = useState(false);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || status !== 'active') return;
    onSendTypedInput(trimmed);
    setInput('');
  };

  const handleCopy = async () => {
    const header = '| Input | Uncle reply | Card shown? | Order on card |';
    const sep = '|---|---|---|---|';
    const rows = results.map(
      (r) =>
        `| ${r.input.replace(/\|/g, '\\|')} | ${r.uncleReply.replace(/\|/g, '\\|')} | ${
          r.cardShown ? 'Yes' : 'No'
        } | ${r.orderOnCard || '-'} |`
    );
    const markdown = [header, sep, ...rows].join('\n');
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback for non-secure contexts
      const ta = document.createElement('textarea');
      ta.value = markdown;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <section className="test-panel" data-testid="test-mode-panel">
      <div className="test-panel-header">
        <div>
          <h2 className="panel-heading">Typed Test Mode (?test=1)</h2>
          <p className="test-panel-note">
            Microphone transmission is disabled. Typed messages use the same real Gemini Live
            session, parser, teaching-target and validation rules.
          </p>
        </div>
        <div className="test-target-badge">
          Target: <strong>{teachingTarget ?? 'None'}</strong>
        </div>
      </div>

      <form className="test-input-form" onSubmit={handleSubmit}>
        {status === 'disconnected' && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onConnectTextSession}
            data-testid="test-connect-btn"
          >
            Start Typed Session
          </button>
        )}
        <input
          type="text"
          className="test-input"
          placeholder={
            status === 'active'
              ? 'Type learner utterance (e.g. Coffee with milk, but not sweet at all.)'
              : 'Connect a session first to type...'
          }
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={status !== 'active'}
          data-testid="test-input"
        />
        <button
          type="submit"
          className="btn btn-primary"
          disabled={status !== 'active' || !input.trim()}
          data-testid="test-send-btn"
        >
          Send
        </button>
      </form>

      <div className="test-results-header">
        <span>Accumulated results ({results.length}) — preserved across Restart</span>
        <div className="test-results-actions">
          <button
            type="button"
            className="btn btn-small"
            onClick={handleCopy}
            disabled={results.length === 0}
            data-testid="copy-results-btn"
          >
            {copied ? 'Copied!' : 'Copy results'}
          </button>
          {results.length > 0 && (
            <button
              type="button"
              className="btn btn-small btn-ghost"
              onClick={onClearResults}
            >
              Clear table
            </button>
          )}
        </div>
      </div>

      <div className="test-table-wrap">
        <table className="test-table" data-testid="test-results-table">
          <thead>
            <tr>
              <th>Input</th>
              <th>Uncle reply</th>
              <th>Card shown?</th>
              <th>Order on card</th>
            </tr>
          </thead>
          <tbody>
            {results.length === 0 ? (
              <tr>
                <td colSpan={4} className="test-table-empty">
                  No typed test turns recorded yet.
                </td>
              </tr>
            ) : (
              results.map((row) => (
                <tr key={row.id}>
                  <td>{row.input}</td>
                  <td>{row.uncleReply || '…'}</td>
                  <td>{row.cardShown ? 'Yes' : 'No'}</td>
                  <td>{row.orderOnCard || '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
