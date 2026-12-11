import { ChatLog, ChatMessage, ChatTab } from '../game/ChatLog';

export interface ChatPanelHooks {
  /** A message typed in the active channel (Enter). */
  onSend(text: string, channel: ChatTab): void;
  /** The chat input opened or closed (pointer lock follows it). */
  onOpenChange?(open: boolean): void;
}

/**
 * The social corner of the HUD: a chat log with Global / Local tabs and a
 * text line, a compact online-player list with clan tags, and a kill feed.
 *
 * The log itself lives in ChatLog (capped, persisted per session); this
 * class only renders it: the feed shows the active tab, keeps at most
 * DOM_CAP lines, and sticks to the newest line unless the player scrolled
 * up to read history.
 */
export class ChatPanel {
  /** Max rendered chat lines; the stored log keeps more. */
  static readonly DOM_CAP = 100;
  /** How long a kill-feed entry stays before fading out (ms). */
  killTtl = 8000;
  /** Max kill-feed entries on screen. */
  static readonly KILL_CAP = 5;

  private chatEl: HTMLElement;
  private feedEl: HTMLElement;
  private inputEl: HTMLInputElement;
  private tabsEl: HTMLElement;
  private playersEl: HTMLElement;
  private playerCountEl: HTMLElement;
  private playerBodyEl: HTMLElement;
  private killEl: HTMLElement;
  private openState = false;

  constructor(private log: ChatLog, private hooks: ChatPanelHooks) {
    this.chatEl = document.getElementById('chat')!;
    this.feedEl = document.getElementById('chat-feed')!;
    this.inputEl = document.getElementById('chat-input') as HTMLInputElement;
    this.tabsEl = document.getElementById('chat-tabs')!;
    this.playersEl = document.getElementById('playerlist')!;
    this.playerCountEl = document.getElementById('playerlist-count')!;
    this.playerBodyEl = document.getElementById('playerlist-body')!;
    this.killEl = document.getElementById('killfeed')!;

    this.tabsEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-chat-tab]');
      if (btn) this.setTab(btn.dataset.chatTab as ChatTab);
    });

    this.inputEl.addEventListener('keydown', (e) => {
      // The chat line owns Enter / Escape / Tab while it has focus.
      if (e.code === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        this.send();
      } else if (e.code === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      } else if (e.code === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        this.setTab(this.log.tab === 'global' ? 'local' : 'global');
      }
    });

    this.inputEl.addEventListener('blur', () => this.close());

    this.renderTabs();
    this.renderFeed();
  }

  /** The chat line is open (typing). */
  get active(): boolean {
    return this.openState;
  }

  /** Focus the text line; the game releases the pointer meanwhile. */
  open(): void {
    if (this.openState) return;
    this.openState = true;
    this.inputEl.classList.remove('hidden');
    this.chatEl.classList.add('typing');
    this.inputEl.focus();
    this.hooks.onOpenChange?.(true);
  }

  /** Blur the text line (Escape, or a sent message). */
  close(): void {
    if (!this.openState) return;
    this.openState = false;
    this.inputEl.classList.add('hidden');
    this.inputEl.value = '';
    this.chatEl.classList.remove('typing');
    this.inputEl.blur();
    this.hooks.onOpenChange?.(false);
  }

  /** Send the current line in the active channel and close. */
  private send(): void {
    const text = this.inputEl.value.trim();
    this.close();
    if (text) this.hooks.onSend(text, this.log.tab);
  }

  /** Switch tab: re-render the feed from the log and persist the choice. */
  setTab(tab: ChatTab): void {
    this.log.tab = tab;
    this.log.save();
    this.renderTabs();
    this.renderFeed();
  }

  private renderTabs(): void {
    for (const btn of this.tabsEl.querySelectorAll<HTMLButtonElement>('button[data-chat-tab]')) {
      btn.classList.toggle('on', btn.dataset.chatTab === this.log.tab);
    }
    this.inputEl.placeholder = this.log.tab === 'local' ? 'Say to nearby players…' : 'Say to everyone…';
  }

  /** Append one message, rendering it only when the active tab shows it. */
  append(m: ChatMessage): void {
    if (m.channel !== 'system' && m.channel !== this.log.tab) return;
    this.addLine(m);
  }

  /** True when the feed is scrolled to (or near) the newest line. */
  private pinned(): boolean {
    return this.feedEl.scrollHeight - this.feedEl.scrollTop - this.feedEl.clientHeight < 24;
  }

  /** Re-render the whole feed for the active tab. */
  private renderFeed(): void {
    this.feedEl.innerHTML = '';
    for (const m of this.log.view().slice(-ChatPanel.DOM_CAP)) this.addLine(m, false);
    this.feedEl.scrollTop = this.feedEl.scrollHeight;
  }

  private addLine(m: ChatMessage, stick = true): void {
    const wasPinned = !stick || this.pinned();
    const el = document.createElement('div');
    el.className = `chat-line ch-${m.channel}`;
    el.dataset.id = String(m.id);
    if (m.channel === 'system') {
      el.innerHTML = `<span class="cl-text">${escapeHtml(m.text)}</span>`;
    } else {
      el.innerHTML = `<span class="cl-ch">${m.channel === 'local' ? 'L' : 'G'}</span>`
        + `<span class="cl-name">${escapeHtml(m.name)}</span>`
        + `<span class="cl-text">${escapeHtml(m.text)}</span>`;
    }
    this.feedEl.appendChild(el);
    while (this.feedEl.children.length > ChatPanel.DOM_CAP) this.feedEl.firstElementChild!.remove();
    if (wasPinned) this.feedEl.scrollTop = this.feedEl.scrollHeight;
  }

  /**
   * The online list: one row per player, clan tag when known, the local
   * player marked. Empty hides the whole panel (solo).
   */
  setPlayers(list: { id: number; name: string; clan?: string | null; self?: boolean }[]): void {
    this.playersEl.classList.toggle('hidden', list.length === 0);
    this.playerCountEl.textContent = String(list.length);
    // Self first, then by name: the caller may hand us any order.
    const rows = [...list].sort((a, b) => (b.self ? 1 : 0) - (a.self ? 1 : 0) || a.name.localeCompare(b.name));
    this.playerBodyEl.innerHTML = rows.map((p) =>
      `<div class="pl-row${p.self ? ' pl-self' : ''}"><span class="pl-name">${escapeHtml(p.name)}</span>`
      + (p.clan ? `<span class="pl-clan">[${escapeHtml(p.clan)}]</span>` : '')
      + `</div>`).join('');
  }

  /**
   * One kill-feed line ("victim" was killed by "killer"), fading after
   * killTtl. Capped so a busy server never floods the corner.
   */
  killFeed(victim: string, killer: string): void {
    const el = document.createElement('div');
    el.className = 'kf-entry';
    el.innerHTML = `<span class="kf-killer">${escapeHtml(killer)}</span>`
      + `<span class="kf-arrow">›</span>`
      + `<span class="kf-victim">${escapeHtml(victim)}</span>`;
    this.killEl.appendChild(el);
    while (this.killEl.children.length > ChatPanel.KILL_CAP) this.killEl.firstElementChild!.remove();
    window.setTimeout(() => {
      el.classList.add('out');
      window.setTimeout(() => el.remove(), 400);
    }, this.killTtl);
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
