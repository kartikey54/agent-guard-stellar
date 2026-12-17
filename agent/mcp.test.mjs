import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("the MCP server lists the four vault tools", async () => {
  const client = new Client({ name: "test", version: "0" });
  const here = new URL(".", import.meta.url).pathname;
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [`${here}mcp.mjs`] }));
  try {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(names, ["agentguard_paid_fetch", "agentguard_pay", "agentguard_status", "agentguard_wait_for_cosign"]);
  } finally {
    await client.close();
  }
});
