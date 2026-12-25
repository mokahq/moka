import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionStore } from "../src/store.js";

describe("session store list", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("gives untitled chats a title and skips files that aren't chats", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "moka-sessions-"));
    await writeFile(path.join(dir, "s_ok.json"), JSON.stringify({ id: "s_ok", title: "Hello", createdAt: 1, updatedAt: 3, messageCount: 2, data: {} }));
    await writeFile(path.join(dir, "s_untitled.json"), JSON.stringify({ id: "s_untitled", createdAt: 1, updatedAt: 2, data: {} }));
    await writeFile(path.join(dir, "s_blank.json"), JSON.stringify({ id: "s_blank", title: "  ", createdAt: 1, updatedAt: 1, data: {} }));
    await writeFile(path.join(dir, "other.json"), JSON.stringify({ hello: "world" }));
    await writeFile(path.join(dir, "null.json"), "null");
    await writeFile(path.join(dir, "broken.json"), "{");
    const list = await new SessionStore(dir).list();
    expect(list.map((s) => [s.id, s.title])).toEqual([
      ["s_ok", "Hello"],
      ["s_untitled", "Untitled chat"],
      ["s_blank", "Untitled chat"],
    ]);
    expect(list[1].messageCount).toBe(0);
  });
});
