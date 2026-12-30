export type Client = 'claude' | 'codex';

export const CLIENT_NAMES: Record<Client, string> = { claude: 'Claude Code', codex: 'Codex' };

export type Status = 'working' | 'turn_done' | 'limit' | 'error';

export interface Command {
  command: string;
  failed: boolean;
  /** End of the output, kept only for failed commands. */
  output?: string;
}

export interface PlanStep {
  step: string;
  status: string;
}

/** One request and the answer it ended with. */
export interface Turn {
  reply: string;
  /** How many tools were used: turns that did a lot usually end with a real progress report. */
  work: number;
}

/** Another repository the session worked in, besides the one it was opened in. */
export interface Folder {
  id: string;
  name: string;
  root: string;
}

/** What we can read out of one client's session file. */
export interface Session {
  cwd?: string;
  title?: string;
  requests: string[];
  replies: string[];
  turns: Turn[];
  summary?: string;
  files: string[];
  commands: Command[];
  plan: PlanStep[];
  limitReached: boolean;
  /** Id of the saved work this session loaded through the MCP server. */
  loadedId?: string;
  /** The session file says the last turn finished normally. */
  ended?: boolean;
  /** When something last happened in the conversation, in milliseconds. */
  lastAt?: number;
  /** Started by the client itself (a reviewer or helper), not by the user. */
  internal: boolean;
}

export interface Checkpoint extends Omit<Session, 'limitReached' | 'internal' | 'turns' | 'lastAt' | 'loadedId' | 'ended'> {
  version: 1;
  id: string;
  client: Client;
  status: Status;
  updatedAt: string;
  cwd: string;
  title: string;
  projectId: string | null;
  projectName: string;
  root: string;
  branch?: string;
  transcript?: string;
  /** The most useful progress reports from the whole session, oldest first. */
  reports?: string[];
  folders?: Folder[];
  /** Root of the other project where most of the latest work happened, if it was not the opened one. */
  activeRoot?: string;
  /** Set when this session picked up another one, so the goal survives several handoffs. */
  origin?: Origin;
}

export interface Origin {
  id?: string;
  /** Folder of the original work, when this session was opened somewhere else. */
  root?: string;
  title: string;
  requests: string[];
}
