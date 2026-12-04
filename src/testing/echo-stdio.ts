/**
 * `echoServer()` over stdio, as a script: what `echoServerPath` points at. Serves both eras.
 */

import { serveStdio } from "@cubicecho/mcp-host/stdio";
import { echoServerFactory } from "./index.ts";

serveStdio(echoServerFactory({ instructions: process.env.MCP_ECHO_INSTRUCTIONS || undefined }));
