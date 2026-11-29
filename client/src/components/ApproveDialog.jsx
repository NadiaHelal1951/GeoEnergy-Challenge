// Pop-up that asks the Manager to confirm before approving, because an approval can't be undone.
import { useState } from 'react';
import { useEscapeKey } from '../useEscapeKey';

export default function ApproveDialog({ document, onConfirm, onCancel }) {
  const [error, setError] = useState('');
  useEscapeKey(onCancel);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    try {
      await onConfirm();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="overlay" onClick={onCancel}>
      <form className="card dialog" onClick={(e) => e.stopPropagation()} onSubmit={handleSubmit}>
        <h3>Approve “{document.title}”?</h3>
        <p className="muted">
          Submitted by {document.owner}. Once approved, the decision can&apos;t be changed.
        </p>

        {error && <p className="error">{error}</p>}

        <div className="actions">
          <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
          <button type="submit">Approve document</button>
        </div>
      </form>
    </div>
  );
}
