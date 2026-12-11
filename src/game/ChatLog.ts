/**
 * The in-game chat log: a capped ring of messages tagged by channel, kept
 * for the browser session (sessionStorage) so a reload inside the same tab
 * keeps the conversation, while a new session starts clean.
 *
 * Channels: 'global' (everyone online), 'local' (nearby talk), 'system'
 * (joins, deaths, connection notes - shown in every tab).
 */

export type ChatChannel = 'global' | 'local' | 'system';
export type ChatTab = 'global' | 'local';

export interface ChatMessage {
  id: number;
  channel: ChatChannel;
  /** Sender name; empty for system entries. */
  name: string;
  text: string;
  /** Wall-clock ms, for ordering only. */
  t: number;
}

export const CHAT_CAP = 200;
export const CHAT_STORAGE_KEY = 'grit-chat-v1';

interface ChatSaved {
  tab: ChatTab;
  messages: ChatMessage[];
}

export class ChatLog {
  messages: ChatMessage[] = [];
  /** The tab the player last read or sent in. */
  tab: ChatTab = 'global';
  private nextId = 1;

  constructor(readonly cap = CHAT_CAP) {}

  /** Append one message, trimming the oldest beyond the cap. */
  add(channel: ChatChannel, name: string, text: string, t = Date.now()): ChatMessage {
    const msg: ChatMessage = { id: this.nextId++, channel, name, text, t };
    this.messages.push(msg);
    if (this.messages.length > this.cap) this.messages.splice(0, this.messages.length - this.cap);
    this.save();
    return msg;
  }

  /** The messages a tab shows: its own channel plus system entries. */
  view(tab: ChatTab = this.tab): ChatMessage[] {
    return this.messages.filter((m) => m.channel === tab || m.channel === 'system');
  }

  clear(): void {
    this.messages = [];
    this.save();
  }

  /** Persist to this browser session (a private-mode failure is silent). */
  save(): void {
    const data: ChatSaved = { tab: this.tab, messages: this.messages };
    try {
      sessionStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(data));
    } catch {
      // Private mode / storage full: the log lives in memory.
    }
  }

  /** Restore this session's log; returns true when something was loaded. */
  loadSaved(): boolean {
    try {
      const raw = sessionStorage.getItem(CHAT_STORAGE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw) as Partial<ChatSaved> | null;
      if (!parsed || !Array.isArray(parsed.messages)) return false;
      this.messages = parsed.messages
        .filter((m): m is ChatMessage => !!m && typeof m.text === 'string'
          && (m.channel === 'global' || m.channel === 'local' || m.channel === 'system'))
        .slice(-this.cap);
      this.nextId = this.messages.reduce((n, m) => Math.max(n, m.id + 1), 1);
      this.tab = parsed.tab === 'local' ? 'local' : 'global';
      return this.messages.length > 0;
    } catch {
      return false;
    }
  }
}
