---
"@mokalabs/core": patch
"@mokalabs/sandbox": patch
---

Fix a crash on load ("can't access property toLowerCase, label is undefined") when a saved chat has no title. Chats without a title now show as "Untitled chat", files in the sessions folder that aren't chats are skipped, and the command palette, chat search and run picker no longer assume every entry has a label.
