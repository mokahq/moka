---
"@mokalabs/core": patch
"@mokalabs/sandbox": patch
---

The model timeout no longer cuts off a local model that's still reading a long prompt. The 2-minute limit for a pause mid-reply started as soon as the response stream opened, before the model's first output, and ignored the model's Timeout. Now the wait for the first output uses the full timeout (5 minutes by default), a Timeout set on the model covers pauses too, and very large values are capped instead of firing at once. The error says whether the model went quiet before its first output or mid-reply. The Timeout field shows its value in words. LM Studio 0.4's `/api/v1/models` is read for the loaded context length, with the model's API key when it has one.
