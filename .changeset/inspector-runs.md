---
"@mokalabs/core": patch
"@mokalabs/sandbox": patch
---

The inspector is organised by run, named after your message. Each run in the event list starts with what you asked, when, the model, tool calls, errors, tokens and duration; a picker at the top finds a run by your message or model and shows only its events (its own, plus the raw MCP messages of its tool calls), with counters for that run. "Inspect run →" in the chat and in test results opens the inspector on that run instead of on its first event, and Download saves just that run, in a file named after the message. `run.start` events carry the user's message as `data.prompt`.

Tool call cards are lighter: a status icon, the tool, its arguments as key-value pairs and a one-line preview of the result (or the error, in red) on one row; opened, the arguments read as a table and the result as text, with a Raw JSON switch. Calls in a row sit together as a list. The fork icon and breakpoint dot beside a tool call line up with its row, and a result's preview shows it on one line (JSON compacted, lines run together) instead of just its first line.
