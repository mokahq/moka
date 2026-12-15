// A browser-like MCP server whose page snapshot is far bigger than a small model's context window.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const server = new McpServer({ name: "browser", version: "1.0.0" });
const row = (i) => `  - listitem [ref=e${i}]: link "Section ${i} of a very long article" [cursor=pointer]`;
server.registerTool("browser_snapshot", { description: "Accessibility snapshot of the current page.", inputSchema: {} }, async () => ({
  content: [{ type: "text", text: `### Page\n- Page Title: A very long article\n### Snapshot\n\`\`\`yaml\n${Array.from({ length: 4000 }, (_, i) => row(i)).join("\n")}\n\`\`\`\nEND OF PAGE` }],
}));
await server.connect(new StdioServerTransport());
