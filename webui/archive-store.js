import { createStore } from "/js/AlpineStore.js";
import { callJsonApi } from "/js/api.js";
import { justToast } from "/index.js";

const model = {
  /** @type {Object<string, {archived_at: number, name: string}>} */
  archived: {},
  /** @type {string[]} */
  customOrder: [],
  /** @type {string[]} original unfiltered context IDs from server */
  _allContextIds: [],

  _observer: null,
  _patched: false,
  _initialized: false,
  _injecting: false,
  _debounceTimer: null,

  // ── Drag state ───────────────────────────────────────────────
  _dragSrcId: null,
  _touchTimer: null,
  _touchStartY: 0,
  _touchClone: null,
  _touchCurrentLi: null,
  _placeholder: null,

  async init() {
    if (this._initialized) return;
    this._initialized = true;
    await this._fetchArchived();
    await this._fetchOrder();
    this._patchApplyContexts();
    this._startObserver();
  },

  // ── Data fetching ──────────────────────────────────────────────

  async _fetchArchived() {
    try {
      const res = await callJsonApi("/plugins/chat_archive/get_archived", {});
      if (res?.ok) {
        this.archived = res.archived || {};
      }
    } catch (e) {
      console.error("[chat_archive] Failed to fetch archived:", e);
    }
  },

  async _fetchOrder() {
    try {
      const res = await callJsonApi("/plugins/chat_archive/get_order", {});
      if (res?.ok) {
        this.customOrder = res.order || [];
      }
    } catch (e) {
      console.error("[chat_archive] Failed to fetch order:", e);
    }
  },

  // ── Archive operations ─────────────────────────────────────────

  isArchived(chatId) {
    return Object.prototype.hasOwnProperty.call(this.archived, chatId);
  },

  async archiveChat(chatId, chatName) {
    try {
      const res = await callJsonApi("/plugins/chat_archive/archive_chat", {
        chat_id: chatId,
        name: chatName || "",
      });
      if (res?.ok) {
        const updated = { ...this.archived };
        updated[chatId] = { archived_at: res.archived_at, name: chatName || "" };
        this.archived = updated;
        this._filterArchivedFromContexts();
        this._scheduleInject();
        justToast("Chat archived", "success", 1500, "chat-archive");
      }
    } catch (e) {
      console.error("[chat_archive] Failed to archive:", e);
      justToast("Failed to archive chat", "error", 2000, "chat-archive");
    }
  },

  async unarchiveChat(chatId) {
    try {
      const res = await callJsonApi("/plugins/chat_archive/unarchive_chat", {
        chat_id: chatId,
      });
      if (res?.ok) {
        const updated = { ...this.archived };
        delete updated[chatId];
        this.archived = updated;
        justToast("Chat restored", "success", 1500, "chat-archive");
      }
    } catch (e) {
      console.error("[chat_archive] Failed to unarchive:", e);
      justToast("Failed to restore chat", "error", 2000, "chat-archive");
    }
  },

  async deleteArchivedChat(chatId) {
    try {
      const { sendJsonData } = await import("/index.js");
      await sendJsonData("/chat_remove", { context: chatId });
      const updated = { ...this.archived };
      delete updated[chatId];
      this.archived = updated;
      justToast("Chat deleted permanently", "success", 1500, "chat-archive");
    } catch (e) {
      console.error("[chat_archive] Failed to delete:", e);
      justToast("Failed to delete chat", "error", 2000, "chat-archive");
    }
  },

  // ── applyContexts patch ────────────────────────────────────────

  _patchApplyContexts() {
    if (this._patched) return;
    const chatsStore = Alpine.store("chats");
    if (!chatsStore) return;

    const original = chatsStore.applyContexts.bind(chatsStore);
    const self = this;

    chatsStore.applyContexts = function (contextsList) {
      original(contextsList);
      self._filterArchivedFromContexts();
      self._applyCustomOrder();
      self._scheduleInject();
    };

    this._patched = true;

    // Apply immediately to current contexts
    this._filterArchivedFromContexts();
    this._applyCustomOrder();
  },

  _filterArchivedFromContexts() {
    const chatsStore = Alpine.store("chats");
    if (!chatsStore) return;

    chatsStore.contexts = chatsStore.contexts.filter(
      (ctx) => !this.isArchived(ctx.id)
    );
  },

  _applyCustomOrder() {
    const chatsStore = Alpine.store("chats");
    if (!chatsStore || !this.customOrder.length) return;

    const orderMap = {};
    this.customOrder.forEach((id, idx) => {
      orderMap[id] = idx;
    });

    chatsStore.contexts = [...chatsStore.contexts].sort((a, b) => {
      const aIdx = orderMap[a.id];
      const bIdx = orderMap[b.id];
      const aHas = aIdx !== undefined;
      const bHas = bIdx !== undefined;

      if (aHas && bHas) return aIdx - bIdx;
      if (aHas) return -1;
      if (bHas) return 1;
      return (b.created_at || 0) - (a.created_at || 0);
    });
  },

  // ── Save order ─────────────────────────────────────────────────

  async _saveCurrentOrder() {
    const chatsStore = Alpine.store("chats");
    if (!chatsStore) return;

    const order = chatsStore.contexts.map((ctx) => ctx.id);
    this.customOrder = order;

    try {
      await callJsonApi("/plugins/chat_archive/save_order", { order });
    } catch (e) {
      console.error("[chat_archive] Failed to save order:", e);
    }
  },

  // ── DOM observation + injection ────────────────────────────────

  _startObserver() {
    const list = document.querySelector(".chats-config-list");
    if (!list) {
      setTimeout(() => this._startObserver(), 500);
      return;
    }

    this._observer = new MutationObserver(() => this._scheduleInject());
    this._observer.observe(list, { childList: true, subtree: true });

    this._scheduleInject();
  },

  _scheduleInject() {
    if (this._debounceTimer) clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => {
      requestAnimationFrame(() => this._injectAll());
    }, 60);
  },

  _injectAll() {
    if (this._injecting) return;
    this._injecting = true;
    try {
      this._injectArchiveButtons();
      this._injectHeaderButton();
      this._injectDragHandles();
    } finally {
      this._injecting = false;
    }
  },

  // ── Archive buttons per chat row ───────────────────────────────

  _injectArchiveButtons() {
    const containers = document.querySelectorAll(
      ".chats-config-list .chat-container"
    );

    containers.forEach((container) => {
      if (container.querySelector(".archive-btn")) return;

      const li = container.closest("li");
      if (!li) return;

      const chatId =
        li.__x_for_context?.id ||
        li._x_dataStack?.[0]?.context?.id ||
        container.dataset.chatId;
      if (!chatId) return;

      const closeBtn = container.querySelector(
        'button[title="Close chat"]'
      );

      const archiveBtn = document.createElement("button");
      archiveBtn.className = "btn-icon-action chat-list-action-btn archive-btn";
      archiveBtn.title = "Archive chat";
      archiveBtn.dataset.chatId = chatId;

      const icon = document.createElement("span");
      icon.className = "material-symbols-outlined";
      icon.textContent = "archive";
      archiveBtn.appendChild(icon);

      archiveBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        const nameEl = container.querySelector(".chat-name");
        const chatName = nameEl ? nameEl.textContent.trim() : "";
        this.archiveChat(chatId, chatName);
      });

      if (closeBtn) {
        closeBtn.before(archiveBtn);
      } else {
        container.appendChild(archiveBtn);
      }
    });
  },

  // ── Header "open archive" button ───────────────────────────────

  _injectHeaderButton() {
    if (document.querySelector(".archive-header-btn")) return;

    const headerRow = document.querySelector(
      ".chats-list-container .section-header-row"
    );
    if (!headerRow) return;

    const newChatBtn = headerRow.querySelector("#newChat");
    if (!newChatBtn) return;

    const btn = document.createElement("button");
    btn.className = "archive-header-btn";
    btn.id = "archiveChats";
    btn.title = "View archived chats";
    btn.setAttribute("aria-label", "View archived chats");

    const icon = document.createElement("span");
    icon.className = "material-symbols-outlined";
    icon.textContent = "inventory_2";
    btn.appendChild(icon);

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (typeof globalThis.openModal === "function") {
        globalThis.openModal("/plugins/chat_archive/webui/archive-modal.html");
      }
    });

    // Wrap both buttons in a flex container so they group on the right
    const wrapper = document.createElement("div");
    wrapper.className = "archive-header-actions";
    newChatBtn.before(wrapper);
    wrapper.appendChild(btn);
    wrapper.appendChild(newChatBtn);
  },

  // ── Drag & drop (desktop + touch) ──────────────────────────────

  _injectDragHandles() {
    const list = document.querySelector(".chats-config-list");
    if (!list) return;

    const lis = list.querySelectorAll(":scope > li, :scope > template + li");

    lis.forEach((li) => {
      if (li.dataset.dragBound) return;
      li.dataset.dragBound = "1";
      li.setAttribute("draggable", "true");

      // Desktop drag events
      li.addEventListener("dragstart", (e) => this._onDragStart(e, li));
      li.addEventListener("dragover", (e) => this._onDragOver(e, li));
      li.addEventListener("dragend", (e) => this._onDragEnd(e));
      li.addEventListener("drop", (e) => this._onDrop(e, li));

      // Touch events (long press to start)
      li.addEventListener("touchstart", (e) => this._onTouchStart(e, li), { passive: false });
      li.addEventListener("touchmove", (e) => this._onTouchMove(e), { passive: false });
      li.addEventListener("touchend", (e) => this._onTouchEnd(e));
      li.addEventListener("touchcancel", (e) => this._onTouchEnd(e));
    });
  },

  // Desktop drag
  _onDragStart(e, li) {
    this._dragSrcId = this._getChatIdFromLi(li);
    if (!this._dragSrcId) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", this._dragSrcId);
    li.style.opacity = "0.4";
    li.classList.add("ca-dragging");
  },

  _onDragOver(e, li) {
    if (!this._dragSrcId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";

    const list = document.querySelector(".chats-config-list");
    if (!list) return;

    // Remove old indicators
    list.querySelectorAll(".ca-drop-above, .ca-drop-below").forEach((el) => {
      el.classList.remove("ca-drop-above", "ca-drop-below");
    });

    const rect = li.getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    if (e.clientY < midY) {
      li.classList.add("ca-drop-above");
    } else {
      li.classList.add("ca-drop-below");
    }
  },

  _onDrop(e, targetLi) {
    e.preventDefault();
    e.stopPropagation();
    if (!this._dragSrcId) return;

    const targetId = this._getChatIdFromLi(targetLi);
    if (!targetId || targetId === this._dragSrcId) return;

    const rect = targetLi.getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    const insertBefore = e.clientY < midY;

    this._reorderContexts(this._dragSrcId, targetId, insertBefore);
  },

  _onDragEnd(e) {
    this._dragSrcId = null;
    // Clean up all drag classes
    document.querySelectorAll(".ca-dragging, .ca-drop-above, .ca-drop-below").forEach((el) => {
      el.classList.remove("ca-dragging", "ca-drop-above", "ca-drop-below");
      el.style.opacity = "";
    });
  },

  // Touch drag (long press)
  _onTouchStart(e, li) {
    if (e.touches.length !== 1) return;

    const touch = e.touches[0];
    this._touchStartY = touch.clientY;
    this._touchCurrentLi = li;

    this._touchTimer = setTimeout(() => {
      // Activate drag mode
      this._dragSrcId = this._getChatIdFromLi(li);
      if (!this._dragSrcId) return;

      li.classList.add("ca-dragging");
      li.style.opacity = "0.4";

      // Create floating clone
      const clone = li.cloneNode(true);
      clone.classList.add("ca-touch-clone");
      const rect = li.getBoundingClientRect();
      clone.style.position = "fixed";
      clone.style.left = rect.left + "px";
      clone.style.top = rect.top + "px";
      clone.style.width = rect.width + "px";
      clone.style.zIndex = "10000";
      clone.style.opacity = "0.85";
      clone.style.pointerEvents = "none";
      clone.style.boxShadow = "0 4px 16px rgba(0,0,0,0.3)";
      clone.style.borderRadius = "4px";
      clone.style.background = "var(--color-panel)";
      document.body.appendChild(clone);
      this._touchClone = clone;

      // Haptic feedback if available
      if (navigator.vibrate) navigator.vibrate(30);
    }, 400);
  },

  _onTouchMove(e) {
    if (!this._dragSrcId || !this._touchClone) {
      // Not in drag mode yet; if moved too far cancel the long press
      if (this._touchTimer) {
        const touch = e.touches[0];
        if (Math.abs(touch.clientY - this._touchStartY) > 10) {
          clearTimeout(this._touchTimer);
          this._touchTimer = null;
        }
      }
      return;
    }

    e.preventDefault();
    const touch = e.touches[0];

    // Move clone
    const rect = this._touchClone.getBoundingClientRect();
    this._touchClone.style.top = (touch.clientY - rect.height / 2) + "px";

    // Find target li
    const list = document.querySelector(".chats-config-list");
    if (!list) return;

    list.querySelectorAll(".ca-drop-above, .ca-drop-below").forEach((el) => {
      el.classList.remove("ca-drop-above", "ca-drop-below");
    });

    const lis = list.querySelectorAll(":scope > li");
    for (const targetLi of lis) {
      if (targetLi.classList.contains("ca-dragging")) continue;
      const r = targetLi.getBoundingClientRect();
      if (touch.clientY >= r.top && touch.clientY <= r.bottom) {
        const mid = r.top + r.height / 2;
        if (touch.clientY < mid) {
          targetLi.classList.add("ca-drop-above");
        } else {
          targetLi.classList.add("ca-drop-below");
        }
        this._touchCurrentLi = targetLi;
        break;
      }
    }
  },

  _onTouchEnd(e) {
    if (this._touchTimer) {
      clearTimeout(this._touchTimer);
      this._touchTimer = null;
    }

    if (this._dragSrcId && this._touchCurrentLi) {
      const targetId = this._getChatIdFromLi(this._touchCurrentLi);
      if (targetId && targetId !== this._dragSrcId) {
        const hasAbove = this._touchCurrentLi.classList.contains("ca-drop-above");
        this._reorderContexts(this._dragSrcId, targetId, hasAbove);
      }
    }

    // Cleanup
    if (this._touchClone) {
      this._touchClone.remove();
      this._touchClone = null;
    }
    this._dragSrcId = null;
    this._touchCurrentLi = null;

    document.querySelectorAll(".ca-dragging, .ca-drop-above, .ca-drop-below").forEach((el) => {
      el.classList.remove("ca-dragging", "ca-drop-above", "ca-drop-below");
      el.style.opacity = "";
    });
  },

  // ── Reorder logic ──────────────────────────────────────────────

  _reorderContexts(srcId, targetId, insertBefore) {
    const chatsStore = Alpine.store("chats");
    if (!chatsStore) return;

    const contexts = [...chatsStore.contexts];
    const srcIdx = contexts.findIndex((c) => c.id === srcId);
    if (srcIdx < 0) return;

    // Remove source
    const [srcItem] = contexts.splice(srcIdx, 1);

    // Find target index in the modified array
    let targetIdx = contexts.findIndex((c) => c.id === targetId);
    if (targetIdx < 0) return;

    if (!insertBefore) {
      targetIdx += 1;
    }

    contexts.splice(targetIdx, 0, srcItem);
    chatsStore.contexts = contexts;

    this._saveCurrentOrder();
    this._scheduleInject();
  },

  // ── Helpers ────────────────────────────────────────────────────

  _getChatIdFromLi(li) {
    if (!li) return null;
    return (
      li.__x_for_context?.id ||
      li._x_dataStack?.[0]?.context?.id ||
      li.querySelector(".chat-container")?.dataset?.chatId ||
      li.querySelector(".archive-btn")?.dataset?.chatId ||
      null
    );
  },
};

export const store = createStore("chatArchive", model);
