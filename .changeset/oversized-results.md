---
"@mokalabs/core": patch
"@mokalabs/sandbox": patch
---

A tool result too big for the model's context window no longer ends the run. Before each model step, Moka cuts the biggest tool results down to fit (start and end kept, with a note to the model saying what was cut); the chat and the inspector keep the whole result, and the inspector's log says what was cut. When a server rejects a prompt and says how big its window is ("maximum context length is 262144 tokens"), Moka remembers it, so Retry is fitted to it. The "can't fit the prompt" error now measures what was actually sent at the step that failed, tool results of the run included (it used to count only the conversation before the run, so a 700 KB page snapshot showed up as "≈24k for the conversation"), and names the result that filled the window.
