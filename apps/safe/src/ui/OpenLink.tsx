import { type FormEvent, useState } from "react";

import { decodeProposal, payloadFromInput, proposalHash } from "../lib/link";

export function OpenLink() {
  const [text, setText] = useState("");
  const [error, setError] = useState(false);
  const open = (event: FormEvent) => {
    event.preventDefault();
    const payload = payloadFromInput(text);
    const proposal = payload ? decodeProposal(payload) : null;
    if (proposal) window.location.hash = proposalHash(proposal);
    else setError(true);
  };
  return (
    <form className="card narrow" onSubmit={open}>
      <h1>Open a link</h1>
      <p className="muted">
        Paste the link another owner sent you. Only the proposal is read from it. The page it points
        to is never opened.
      </p>
      <label className={`field ${error ? "bad" : ""}`}>
        <span>Proposal link</span>
        <textarea
          rows={5}
          value={text}
          spellCheck={false}
          autoFocus
          onChange={(e) => {
            setText(e.target.value);
            setError(false);
          }}
        />
        {error && (
          <small role="alert">This link is incomplete or was changed. Ask for a new copy.</small>
        )}
      </label>
      <button className="button primary" type="submit" disabled={!text.trim()}>
        Check this proposal
      </button>
    </form>
  );
}
