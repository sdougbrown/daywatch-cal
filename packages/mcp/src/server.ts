import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';

import { VERSION } from './_version.js';
import { CalendarSession } from './state.js';
import { errorResult, findToolEntry, MCP_TOOL_ACTIONS, TOOLS } from './tools.js';

const SERVER_INSTRUCTIONS = `Calendar computation engine powered by @daywatch/cal. Handles RRULE expansion, timezone math, conflict detection, free-slot search, schedule scoring, and what-if simulation across providers.

WHEN TO USE daywatch-cal vs. A LIVE CALENDAR MCP (Google Calendar, Outlook):
- Use the source calendar MCP for simple single-provider reads and writes (creating, updating, deleting, RSVPing).
- Use daywatch-cal for cross-provider availability, schedule quality scoring, what-if previews, .ics / feed parsing, and offline snapshot analysis.

TOOLS (each routes via an \`action\` enum):
- \`calendar\`: load (from inline \`data\`, disk \`path\`, or \`https\`/\`webcal\` \`url\`), remove, set_timezone, export_ics.
- \`inspect\`: calendars, ranges (series-grouped inventory), day (timed slots + overnight continuations + all-day spans), expand (concrete occurrences).
- \`find\`: conflicts, free_slots (1+ days, 1+ calendars; use \`limit: 1\` for next free slot), shared_events (UID-matched across calendars), score.
- \`changes\`: preview (before/after score without mutating) and apply (atomic in-session edit).

LOADING RULES:
- Pass Google Calendar / Microsoft Graph payloads with \`source: "gcal"\` or \`source: "msft"\` — never hand-convert them to \`"ranges"\`, which drops transparency, declined/working-location filtering, and timezone offset reconciliation.
- When data is already on disk (such as a large list_events dump), use \`calendar(action: "load", path, source)\` instead of reading it into context.
- For feed URLs, use \`calendar(action: "load", url)\` instead of fetching with curl/WebFetch.
- Loaded calendars persist for the session. Query narrow windows (1–2 weeks) and use \`YYYY-MM-DD\` dates and 24-hour \`HH:mm\` times.`;

export { MCP_TOOL_ACTIONS, TOOLS };

export async function handleToolCall(
  session: CalendarSession,
  name: string,
  rawArgs?: Record<string, unknown>,
): Promise<CallToolResult> {
  const entry = findToolEntry(name);
  if (!entry) {
    return errorResult(`Unknown tool: ${name}`);
  }

  try {
    return await entry.handler(session, rawArgs ?? {});
  } catch (error) {
    return errorResult(error instanceof Error ? error.message : String(error));
  }
}

export function createServer(session = new CalendarSession()): Server {
  const server = new Server(
    { name: 'daywatch-mcp', version: VERSION },
    {
      capabilities: {
        tools: {},
      },
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) =>
    handleToolCall(session, request.params.name, request.params.arguments),
  );

  return server;
}
