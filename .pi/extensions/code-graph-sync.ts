/**
 * Code-graph sync extension
 *
 * After any write/edit/bash tool call that might change source files,
 * runs `code-graph incremental-index` to keep the index up to date.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execSync } from "node:child_process";

const WRITE_TOOLS = new Set(["write", "edit"]);
const BASH_PATTERNS = [
  /\bwrite\b/,
  /\bedit\b/,
  /\bcat\b.*>/,
  /\btee\b/,
  /\bmv\b/,
  /\bcp\b/,
  /\bmkdir\b/,
  /\brm\b/,
  /\btouch\b/,
  /\bchmod\b/,
  /\bchown\b/,
  /\bpatch\b/,
  /\bapply\b/,
];

function mightChangeFiles(event: any): boolean {
  if (WRITE_TOOLS.has(event.toolName)) return true;
  if (event.toolName === "bash") {
    const cmd = event.input?.command ?? "";
    return BASH_PATTERNS.some((re) => re.test(cmd));
  }
  return false;
}

export default function (pi: ExtensionAPI) {
  pi.on("tool_result", async (event, ctx) => {
    if (!mightChangeFiles(event)) return;

    try {
      execSync("code-graph incremental-index --quiet", {
        cwd: ctx.cwd,
        stdio: "pipe",
        timeout: 30_000,
      });
    } catch {
      // index lock held by the MCP server — skip silently
    }
  });
}