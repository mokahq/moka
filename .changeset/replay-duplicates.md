---
"@mokalabs/sandbox": patch
---

Replay stands in for the live server instead of running next to it. Replaying a recording now puts the replay in the live server's place in the workspace (the model sees each tool once, and can't call the real server by mistake); a replay of another recording of the same server replaces the first one. The sidebar marks replay servers, and "use live" switches back in one click. Replaying a recording that already has a replay server reuses it.

Configs from before are cleaned up when Moka starts: replay servers made from the same recording are merged, and a replay in a workspace that also has its live server is taken out of that workspace (it stays in Settings). Servers that share a name are told apart in the sidebar, the Tools picker, Settings and the inspector: a replay by when its recording was made, anything else by its id. In Settings, a replay reads "Replay of filesystem · recorded Dec 5, 03:07" instead of its file path.
