/**
 * Slash commands the chat composer understands. Commands run locally in the
 * renderer: they never reach the agent or the API, so the transcript only
 * holds real prompts and replies.
 */
export const chatCommands = [
  {
    name: 'clear',
    description: 'Start a new conversation',
  },
  {
    name: 'compact',
    description: 'Summarize the thread to free context',
  },
  {
    name: 'help',
    description: 'List the available commands',
  },
  {
    name: 'copy',
    description: 'Copy the last reply',
  },
  {
    name: 'stop',
    description: 'Stop the run in progress',
  },
  {
    name: 'dark',
    description: 'Switch to the dark theme',
  },
  {
    name: 'light',
    description: 'Switch to the light theme',
  },
  {
    name: 'system',
    description: 'Follow the system theme',
  },
  {
    name: 'overview',
    description: 'Open the project overview',
  },
  {
    name: 'diagrams',
    description: 'Open saved diagrams',
  },
  {
    name: 'observability',
    description: 'Open observability',
  },
  {
    name: 'actions',
    description: 'Open recent actions',
  },
  {
    name: 'permissions',
    description: 'Open permissions',
  },
  {
    name: 'settings',
    description: 'Open settings',
  },
] as const

export type ChatCommand = (typeof chatCommands)[number]

const commandMarker = '/'

/**
 * Reads the command part of a draft. Returns `null` when the text is a normal
 * message, the command without the slash otherwise (`/` yields an empty one).
 * Commands take no arguments, so any whitespace means ordinary text.
 */
function commandQuery(text: string): string | null {
  const trimmed = text.trim().toLowerCase()
  if (!trimmed.startsWith(commandMarker)) return null

  const query = trimmed.slice(commandMarker.length)
  if (/\s/.test(query)) return null
  return query
}

/** Commands whose names start with the typed draft, for the composer menu. */
export function matchingChatCommands(text: string): readonly ChatCommand[] {
  const query = commandQuery(text)
  if (query === null) return []
  return chatCommands.filter((command) => command.name.startsWith(query))
}

export type CommandResolution =
  | { type: 'run'; command: ChatCommand }
  | { type: 'unknown'; input: string }

/**
 * Decides what Enter should do with the draft: run an exact command, run one
 * whose name is the only match for the typed prefix, or report an unknown one.
 * `null` leaves the draft alone so it is sent as a normal message.
 */
export function resolveChatCommand(text: string): CommandResolution | null {
  const query = commandQuery(text)
  if (query === null || query === '') return null

  const matches = chatCommands.filter((command) =>
    command.name.startsWith(query),
  )
  if (matches.length === 0) return { type: 'unknown', input: text.trim() }
  const only = matches[0]
  if (matches.length === 1 && only) return { type: 'run', command: only }

  const exact = chatCommands.find((command) => command.name === query)
  return exact
    ? { type: 'run', command: exact }
    : { type: 'unknown', input: text.trim() }
}

/** `/help` body: one line per command, generated from the same list. */
export function chatCommandsHelp(): string {
  return [
    'Available commands:',
    ...chatCommands.map(
      (command) => `/${command.name} — ${command.description}`,
    ),
    '',
    'Type a command in the composer and press Enter.',
  ].join('\n')
}
