---
"@mokalabs/core": patch
"@mokalabs/sandbox": patch
---

Run map: see one run as a map. Open it from the inspector's header or "Run map →" under a reply; it opens in place of the page, inside the app (Back or Esc returns), and fits its columns to the space there is. The map shows your message, each model step (input tokens, time), the tool calls it made (the wait for your approval, the result's size, retries, results cut to fit) and the servers they went to, and how the run ended. Click a node for its details or to jump to its events. Beside it, the context per step against the model's window, with oversized results marked; below, a replay (1×, 2×, 5×, or drag the playhead). A Timeline tab puts the model, your approvals and each server in their own lane, with where the time went. Each model step's `llm.request` event now carries the model's context window when it's known, and big event payloads keep the call id they belong to when they're shortened for the inspector.
