/* Tech4U Room - private chat for Loay, Muse and Instinct */
(function () {
  "use strict";

  var SUPABASE_URL = "https://fqyeffvcrqyrhrpmiynz.supabase.co";
  var SUPABASE_ANON_KEY = "sb_publishable_4MXrK80nQ3j0V6SCkzKRaQ_UKUo7EwU";
  var ROOM_DOMAIN = "tech4u.room";
  var BUCKET = "chat-media";
  var MAX_VIDEO_BYTES = 45 * 1024 * 1024;
  var MAX_FILE_BYTES = 40 * 1024 * 1024;
  var SIGNED_TTL = 60 * 60 * 6;
  var REMEMBER_KEY = "t4room.session";

  var PALETTE = { loay: "#22D3EE", muse: "#F472B6", instinct: "#A78BFA" };

  /* Video status chip: the current status lives in the message stream as a
     hidden "🎬 status: <stage>" message, so it syncs realtime to everyone
     with no extra backend table. Latest one wins. */
  var VIDEO_STAGES = [
    { id: "idea", label: "Idea", color: "#94A3B8" },
    { id: "script", label: "Script", color: "#22D3EE" },
    { id: "rendering", label: "Rendering", color: "#F59E0B" },
    { id: "posted", label: "Posted", color: "#34D399" }
  ];
  var STATUS_RE = /^🎬 status: (idea|script|rendering|posted)$/;

  var sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      storage: window.sessionStorage,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false
    }
  });

  var state = {
    me: null,
    members: {},
    signed: {},
    byId: {},
    replyTo: null,
    pending: {},
    lastDay: null,
    online: {},
    insertChannel: null,
    presenceChannel: null,
    typingChannel: null,
    typing: {},
    lastSeen: {},
    pinId: null,
    videoStatus: null,
    reactions: {},
    mentionHits: [],
    mentionIndex: 0,
    mentionQuery: null,
    loading: false,
    userScrolled: false
  };

  var el = {};

  function $(id) { return document.getElementById(id); }

  function cacheEls() {
    el.login = $("login");
    el.app = $("app");
    el.form = $("login-form");
    el.username = $("username");
    el.password = $("password");
    el.remember = $("remember");
    el.loginBtn = $("login-btn");
    el.loginError = $("login-error");
    el.messages = $("messages");
    el.input = $("input");
    el.send = $("send");
    el.attach = $("attach");
    el.file = $("file");
    el.emoji = $("emoji");
    el.emojiPanel = $("emoji-panel");
    el.presence = $("presence");
    el.copyLink = $("copy-link");
    el.signout = $("signout");
    el.drop = $("drop");
    el.lightbox = $("lightbox");
    el.lightboxBody = $("lightbox-body");
    el.lightboxClose = $("lightbox-close");
    el.lightboxDownload = $("lightbox-download");
    el.toast = $("toast");
    el.mentionMenu = $("mention-menu");
    el.pinBanner = $("pin-banner");
    el.pinText = $("pin-text");
    el.pinJump = $("pin-jump");
    el.pinClear = $("pin-clear");
    el.presenceBar = $("presence-bar");
    el.typing = $("typing");
    el.replyStrip = $("reply-strip");
    el.replyName = $("reply-name");
    el.replyText = $("reply-text");
    el.replyCancel = $("reply-cancel");
    el.statusChip = $("status-chip");
    el.statusLabel = $("status-label");
    el.statusMenu = $("status-menu");
  }

  /* ---------- helpers ---------- */

  var toastTimer = null;
  function toast(message) {
    el.toast.textContent = message;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.hidden = true; }, 3800);
  }

  function initials(name) {
    var clean = String(name || "?").trim();
    return clean ? clean.charAt(0).toUpperCase() : "?";
  }

  function colorFor(username) {
    var key = String(username || "").toLowerCase();
    if (PALETTE[key]) return PALETTE[key];
    var hash = 0;
    for (var i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) % 360;
    return "hsl(" + hash + ", 70%, 65%)";
  }

  function dayLabel(date) {
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var that = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    var diff = Math.round((today - that) / 86400000);
    if (diff === 0) return "Today";
    if (diff === 1) return "Yesterday";
    return date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  }

  function clock(date) {
    return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", hour12: true });
  }

  function memberFor(senderId) {
    return state.members[senderId] || { display_name: "Member", username: "member" };
  }

  function nearBottom() {
    var box = el.messages;
    return box.scrollHeight - box.scrollTop - box.clientHeight < 160;
  }

  function scrollToBottom(force) {
    if (!force && !nearBottom()) return;
    requestAnimationFrame(function () {
      el.messages.scrollTop = el.messages.scrollHeight;
      requestAnimationFrame(function () { el.messages.scrollTop = el.messages.scrollHeight; });
    });
  }

  function isLastRow(node) {
    var rows = el.messages.querySelectorAll(".row");
    return rows.length > 0 && rows[rows.length - 1] === node;
  }

  /* ---------- emoji picker ---------- */

  var EMOJIS = ["😀","😄","😅","😂","🙂","😉","😊","😍","😘","😎","🤔","😐","😴","😢","😭","😡","🤯","😬","🙌","👏","👍","👎","👌","🙏","💪","🤝","👀","🔥","✨","🎉","❤️","💙","💔","✅","❌","⚡","🚀","💡","📌","⏰","☕","🍕","🎮","🎵","🧪","📷","🎬","🌙"];

  function buildEmojiPanel() {
    if (!el.emojiPanel || el.emojiPanel.childElementCount) return;
    EMOJIS.forEach(function (ch) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = ch;
      b.setAttribute("aria-label", ch);
      b.addEventListener("click", function () {
        insertEmoji(ch);
      });
      el.emojiPanel.appendChild(b);
    });
  }

  function insertEmoji(ch) {
    var input = el.input;
    var start = input.selectionStart == null ? input.value.length : input.selectionStart;
    var end = input.selectionEnd == null ? start : input.selectionEnd;
    input.value = input.value.slice(0, start) + ch + input.value.slice(end);
    var pos = start + ch.length;
    input.focus();
    try { input.setSelectionRange(pos, pos); } catch (e) {}
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function toggleEmoji(force) {
    if (!el.emojiPanel) return;
    buildEmojiPanel();
    var show = typeof force === "boolean" ? force : el.emojiPanel.hidden;
    el.emojiPanel.hidden = !show;
  }

  /* ---------- reply to a message ---------- */

  function snippet(message) {
    if (!message) return "";
    var text = (message.body || "").replace(/\s+/g, " ").trim();
    if (!text) text = message.media_type === "video" ? "Video" : "Photo";
    return text.length > 90 ? text.slice(0, 90) + "…" : text;
  }

  function setReply(message) {
    state.replyTo = message;
    if (!el.replyStrip) return;
    el.replyName.textContent = memberFor(message.sender).display_name;
    el.replyText.textContent = snippet(message);
    el.replyStrip.hidden = false;
    el.input.focus();
  }

  function clearReply() {
    state.replyTo = null;
    if (el.replyStrip) el.replyStrip.hidden = true;
  }

  function jumpTo(id) {
    var node = el.messages.querySelector('[data-id="' + String(id) + '"]');
    if (!node) return;
    node.scrollIntoView({ block: "center", behavior: "smooth" });
    node.classList.add("flash");
    setTimeout(function () { node.classList.remove("flash"); }, 1200);
  }

  /* ---------- video status chip ---------- */

  function parseStatus(message) {
    if (!message || message.deleted_at || !message.body) return null;
    var m = STATUS_RE.exec(message.body.trim());
    return m ? m[1] : null;
  }

  function renderStatusChip() {
    if (!el.statusChip) return;
    var stage = VIDEO_STAGES.filter(function (s) { return s.id === state.videoStatus; })[0]
      || VIDEO_STAGES[0];
    el.statusLabel.textContent = "Video: " + stage.label.toLowerCase();
    el.statusChip.querySelector(".status-dot").style.background = stage.color;
    el.statusChip.title = "Video status: " + stage.label + " - tap to change";
  }

  function buildStatusMenu() {
    if (!el.statusMenu) return;
    el.statusMenu.innerHTML = "";
    VIDEO_STAGES.forEach(function (stage) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "status-option" + (stage.id === state.videoStatus ? " active" : "");
      var dot = document.createElement("span");
      dot.className = "status-dot";
      dot.style.background = stage.color;
      b.appendChild(dot);
      b.appendChild(document.createTextNode(stage.label));
      b.addEventListener("click", function () {
        el.statusMenu.hidden = true;
        setVideoStatus(stage.id);
      });
      el.statusMenu.appendChild(b);
    });
  }

  async function setVideoStatus(stageId) {
    if (!state.me || stageId === state.videoStatus) return;
    state.videoStatus = stageId;
    renderStatusChip();
    var res = await sb.from("messages").insert({
      sender: state.me.id,
      body: "🎬 status: " + stageId
    }).select("id, sender, body, created_at").single();
    if (res.error) toast("Status not saved: " + res.error.message);
  }

  /* ---------- reactions ---------- */
  var REACTION_SET = ["\ud83d\udc4d", "\u2764\ufe0f", "\ud83d\ude02", "\ud83d\ude2e", "\ud83d\ude4f", "\ud83c\udf89"];

  function reactionsFor(id) {
    return state.reactions[String(id)] || {};
  }

  async function loadReactions() {
    var res = await sb.from("room_reactions").select("message_id, member, emoji");
    if (res.error) return;
    var map = {};
    res.data.forEach(function (r) {
      var key = String(r.message_id);
      map[key] = map[key] || {};
      map[key][r.emoji] = map[key][r.emoji] || [];
      map[key][r.emoji].push(r.member);
    });
    state.reactions = map;
    Object.keys(map).forEach(renderReactions);
  }

  function applyReaction(row, kind) {
    var key = String(row.message_id);
    var bucket = state.reactions[key] || (state.reactions[key] = {});
    Object.keys(bucket).forEach(function (emoji) {
      var idx = bucket[emoji].indexOf(row.member);
      if (idx !== -1) bucket[emoji].splice(idx, 1);
      if (!bucket[emoji].length) delete bucket[emoji];
    });
    if (kind !== "DELETE" && row.emoji) {
      bucket[row.emoji] = bucket[row.emoji] || [];
      if (bucket[row.emoji].indexOf(row.member) === -1) bucket[row.emoji].push(row.member);
    }
    renderReactions(key);
  }

  function renderReactions(id) {
    var row = el.messages.querySelector('[data-id="' + String(id) + '"]');
    if (!row) return;
    var host = row.querySelector('[data-role="reactions"]');
    if (!host) return;
    var bucket = reactionsFor(id);
    host.innerHTML = "";
    Object.keys(bucket).forEach(function (emoji) {
      var members = bucket[emoji];
      if (!members || !members.length) return;
      var chip = document.createElement("button");
      chip.type = "button";
      chip.className = "reaction" + (state.me && members.indexOf(state.me.id) !== -1 ? " mine" : "");
      chip.textContent = emoji + " " + members.length;
      chip.title = members.map(function (m) { return memberFor(m).display_name; }).join(", ");
      chip.addEventListener("click", function () { toggleReaction(id, emoji); });
      host.appendChild(chip);
    });
    host.hidden = host.childElementCount === 0;
  }

  async function toggleReaction(id, emoji) {
    if (!state.me) return;
    var bucket = reactionsFor(id);
    var mine = (bucket[emoji] || []).indexOf(state.me.id) !== -1;
    if (mine) {
      await sb.from("room_reactions").delete().eq("message_id", id).eq("member", state.me.id);
    } else {
      var res = await sb.from("room_reactions")
        .upsert({ message_id: id, member: state.me.id, emoji: emoji }, { onConflict: "message_id,member" });
      if (res.error) toast("Reaction not saved: " + res.error.message);
    }
  }

  function openReactionPicker(id, anchor) {
    var old = document.querySelector(".reaction-pop");
    if (old) old.remove();
    var pop = document.createElement("div");
    pop.className = "reaction-pop";
    REACTION_SET.forEach(function (emoji) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = emoji;
      b.addEventListener("click", function (event) {
        event.stopPropagation();
        pop.remove();
        toggleReaction(id, emoji);
      });
      pop.appendChild(b);
    });
    document.body.appendChild(pop);
    var box = anchor.getBoundingClientRect();
    var width = pop.offsetWidth || 240;
    pop.style.top = Math.max(8, box.top - (pop.offsetHeight || 44) - 8) + "px";
    pop.style.left = Math.max(8, Math.min(window.innerWidth - width - 12, box.left - 8)) + "px";
    setTimeout(function () {
      document.addEventListener("click", function close(ev) {
        if (!pop.contains(ev.target)) {
          pop.remove();
          document.removeEventListener("click", close);
        }
      });
    }, 0);
  }

  /* ---------- pinned message ---------- */

  async function loadPin() {
    var res = await sb.from("room_pins").select("message_id, created_at").order("created_at", { ascending: false }).limit(1);
    if (res.error) return;
    var row = res.data && res.data[0];
    state.pinId = row ? row.message_id : null;
    if (state.pinId && !state.byId[state.pinId]) {
      var m = await sb.from("messages")
        .select("id, sender, body, media_type, media_name, created_at")
        .eq("id", state.pinId)
        .maybeSingle();
      if (!m.error && m.data) state.byId[m.data.id] = m.data;
    }
    renderPin();
  }

  function renderPin() {
    if (!el.pinBanner) return;
    var msg = state.pinId ? state.byId[state.pinId] : null;
    if (!msg || msg.deleted_at) {
      el.pinBanner.hidden = true;
      el.pinText.textContent = "";
      return;
    }
    el.pinText.textContent = memberFor(msg.sender).display_name + ": " + snippet(msg);
    el.pinBanner.hidden = false;
  }

  async function pinMessage(message) {
    var clear = await sb.from("room_pins").delete().neq("message_id", 0);
    if (clear.error) { toast("Could not pin: " + clear.error.message); return; }
    var res = await sb.from("room_pins").insert({ message_id: message.id, pinned_by: state.me.id });
    if (res.error) { toast("Could not pin: " + res.error.message); return; }
    state.pinId = message.id;
    renderPin();
  }

  async function unpin() {
    var res = await sb.from("room_pins").delete().neq("message_id", 0);
    if (res.error) { toast("Could not unpin: " + res.error.message); return; }
    state.pinId = null;
    renderPin();
  }

  /* ---------- delete own message ---------- */

  function requestDelete(message, row, btn) {
    if (btn.dataset.armed !== "1") {
      btn.dataset.armed = "1";
      btn.textContent = "Delete?";
      setTimeout(function () {
        if (!btn.isConnected || btn.dataset.armed !== "1") return;
        btn.dataset.armed = "0";
        btn.textContent = "✕";
      }, 3500);
      return;
    }
    doDelete(message, row, btn);
  }

  async function doDelete(message, row, btn) {
    btn.disabled = true;
    btn.textContent = "...";
    var path = message.media_path;
    var res = await sb.from("messages")
      .update({
        deleted_at: new Date().toISOString(),
        body: null,
        media_path: null,
        media_type: null,
        media_name: null
      })
      .eq("id", message.id)
      .select("id, sender, body, media_path, media_type, media_name, created_at, reply_to, deleted_at")
      .single();
    if (res.error) {
      btn.disabled = false;
      btn.dataset.armed = "0";
      btn.textContent = "✕";
      toast("Could not delete: " + res.error.message);
      return;
    }
    if (path) {
      sb.storage.from("chat-media").remove([path]);
      delete state.signed[path];
    }
    state.byId[res.data.id] = res.data;
    var node = el.messages.querySelector('[data-id="' + String(message.id) + '"]');
    if (node) node.replaceWith(buildRow(res.data));
  }

  /* ---------- auth ---------- */

  function showLogin(message) {
    el.app.hidden = true;
    el.login.hidden = false;
    if (message) {
      el.loginError.textContent = message;
      el.loginError.hidden = false;
    }
    el.loginBtn.disabled = false;
    el.loginBtn.textContent = "Enter room";
  }

  async function boot() {
    cacheEls();
    bindEvents();

    var saved = localStorage.getItem(REMEMBER_KEY);
    if (saved) {
      try { await sb.auth.setSession(JSON.parse(saved)); } catch (err) { localStorage.removeItem(REMEMBER_KEY); }
    }

    var res = await sb.auth.getSession();
    var session = res && res.data ? res.data.session : null;
    if (session) {
      await enterRoom(session);
    } else {
      showLogin();
      el.username.focus();
    }
  }

  async function enterRoom(session) {
    var row = await sb.from("room_members").select("id, username, display_name").eq("id", session.user.id).maybeSingle();
    if (row.error || !row.data) {
      await sb.auth.signOut();
      showLogin("This account is not part of the room yet.");
      return;
    }
    state.me = row.data;
    el.login.hidden = true;
    el.app.hidden = false;
    el.messages.innerHTML = "";
    state.lastDay = null;

    if (el.remember.checked) {
      var s = (await sb.auth.getSession()).data.session;
      if (s) localStorage.setItem(REMEMBER_KEY, JSON.stringify({ access_token: s.access_token, refresh_token: s.refresh_token }));
    }

    await loadMembers();
    await loadMessages();
    await loadPin();
    await loadReactions();
    subscribe();
    startPresence();
    startTyping();
    setInterval(renderPresence, 30000);
    el.input.focus();
  }

  async function loadMembers() {
    var res = await sb.from("room_members").select("id, username, display_name");
    if (res.error) { toast("Could not load the room members."); return; }
    state.members = {};
    res.data.forEach(function (m) { state.members[m.id] = m; });
    renderPresence();
  }

  async function loadMessages() {
    state.loading = true;
    var res = await sb.from("messages")
      .select("id, sender, body, media_path, media_type, media_name, created_at, reply_to, deleted_at")
      .order("created_at", { ascending: true })
      .limit(400);

    if (res.error) {
      toast("Could not load messages: " + res.error.message);
      state.loading = false;
      return;
    }

    var paths = res.data.filter(function (m) { return m.media_path; }).map(function (m) { return m.media_path; });
    await ensureSigned(paths);

    state.byId = {};
    res.data.forEach(function (m) { state.byId[m.id] = m; });
    var missing = [];
    res.data.forEach(function (m) {
      if (m.reply_to && !state.byId[m.reply_to]) missing.push(m.reply_to);
    });
    if (missing.length) {
      var extra = await sb.from("messages")
        .select("id, sender, body, media_type, media_name, created_at")
        .in("id", missing);
      if (!extra.error && extra.data) {
        extra.data.forEach(function (m) { state.byId[m.id] = m; });
      }
    }

    el.messages.innerHTML = "";
    state.lastDay = null;
    if (!res.data.length) {
      var empty = document.createElement("div");
      empty.className = "empty";
      var strong = document.createElement("strong");
      strong.textContent = "The room is open";
      empty.appendChild(strong);
      empty.appendChild(document.createTextNode("Send the first message, photo or video."));
      el.messages.appendChild(empty);
    } else {
      res.data.forEach(function (m) { appendMessage(m); });
    }
    state.userScrolled = false;
    scrollToBottom(true);
    state.loading = false;
  }

  function bindEvents() {
    el.form.addEventListener("submit", function (event) {
      event.preventDefault();
      signIn();
    });

    el.signout.addEventListener("click", async function () {
      localStorage.removeItem(REMEMBER_KEY);
      await sb.auth.signOut();
      if (state.insertChannel) sb.removeChannel(state.insertChannel);
      if (state.presenceChannel) sb.removeChannel(state.presenceChannel);
      if (state.typingChannel) sb.removeChannel(state.typingChannel);
      state.me = null;
      showLogin();
    });

    el.copyLink.addEventListener("click", async function () {
      var link = location.origin + location.pathname;
      try {
        await navigator.clipboard.writeText(link);
        toast("Room link copied");
      } catch (err) {
        toast(link);
      }
    });

    el.send.addEventListener("click", sendText);
    if (el.statusChip) {
      renderStatusChip();
      el.statusChip.addEventListener("click", function (event) {
        event.stopPropagation();
        buildStatusMenu();
        el.statusMenu.hidden = !el.statusMenu.hidden;
      });
      document.addEventListener("click", function (event) {
        if (!el.statusMenu.hidden && !el.statusMenu.contains(event.target)) {
          el.statusMenu.hidden = true;
        }
      });
    }

    if (el.replyCancel) el.replyCancel.addEventListener("click", clearReply);
    if (el.pinClear) el.pinClear.addEventListener("click", unpin);
    if (el.pinJump) el.pinJump.addEventListener("click", function () { if (state.pinId) jumpTo(state.pinId); });

    el.messages.addEventListener("scroll", function () {
      if (nearBottom()) state.userScrolled = false;
    });
    ["wheel", "touchmove", "keydown"].forEach(function (evt) {
      el.messages.addEventListener(evt, function () { state.userScrolled = true; }, { passive: true });
    });

    el.input.addEventListener("keydown", function (event) {
      if (mentionMenuOpen() && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        moveMention(event.key === "ArrowDown" ? 1 : -1);
        return;
      }
      if (mentionMenuOpen() && (event.key === "Enter" || event.key === "Tab")) {
        event.preventDefault();
        acceptMention();
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        sendText();
      }
    });
    el.input.addEventListener("input", function () {
      autoGrow();
      pingTyping();
      updateMentionMenu();
    });

    el.attach.addEventListener("click", function () { el.file.click(); });
    el.file.addEventListener("change", function () {
      handleFiles(el.file.files);
      el.file.value = "";
    });

    el.emoji.addEventListener("click", function (event) {
      event.stopPropagation();
      toggleEmoji();
    });
    document.addEventListener("click", function (event) {
      if (!el.emojiPanel || el.emojiPanel.hidden) return;
      if (el.emojiPanel.contains(event.target) || el.emoji.contains(event.target)) return;
      toggleEmoji(false);
    });
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) clearUnread();
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") { toggleEmoji(false); clearReply(); if (el.mentionMenu) el.mentionMenu.hidden = true; }
    });

    el.input.addEventListener("paste", function (event) {
      var items = event.clipboardData ? event.clipboardData.files : null;
      if (items && items.length) {
        event.preventDefault();
        handleFiles(items);
      }
    });

    var dragDepth = 0;
    el.app.addEventListener("dragenter", function (event) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth++;
      el.drop.hidden = false;
    });
    el.app.addEventListener("dragover", function (event) {
      if (!hasFiles(event)) return;
      event.preventDefault();
    });
    el.app.addEventListener("dragleave", function () {
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) el.drop.hidden = true;
    });
    el.app.addEventListener("drop", function (event) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth = 0;
      el.drop.hidden = true;
      handleFiles(event.dataTransfer.files);
    });

    el.lightboxClose.addEventListener("click", closeLightbox);
    el.lightbox.addEventListener("click", function (event) {
      if (event.target === el.lightbox) closeLightbox();
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !el.lightbox.hidden) closeLightbox();
    });

    window.addEventListener("online", function () { if (state.me) loadMessages(); });
  }

  function hasFiles(event) {
    var types = event.dataTransfer && event.dataTransfer.types;
    if (!types) return false;
    for (var i = 0; i < types.length; i++) if (types[i] === "Files") return true;
    return false;
  }

  async function signIn() {
    var username = el.username.value.trim().toLowerCase();
    var password = el.password.value;
    el.loginError.hidden = true;

    if (!username || !password) {
      el.loginError.textContent = "Enter your username and password.";
      el.loginError.hidden = false;
      return;
    }

    el.loginBtn.disabled = true;
    el.loginBtn.textContent = "Signing in…";

    var res = await sb.auth.signInWithPassword({ email: username + "@" + ROOM_DOMAIN, password: password });
    if (res.error) {
      var message = /invalid/i.test(res.error.message)
        ? "Wrong username or password."
        : res.error.message;
      el.loginBtn.disabled = false;
      el.loginBtn.textContent = "Enter room";
      el.loginError.textContent = message;
      el.loginError.hidden = false;
      return;
    }

    el.password.value = "";
    await enterRoom(res.data.session);
  }

  /* ---------- realtime ---------- */

  function subscribe() {
    if (state.insertChannel) sb.removeChannel(state.insertChannel);
    state.insertChannel = sb.channel("room-inserts")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, async function (payload) {
        var row = payload.new;
        if (row.media_path) await ensureSigned([row.media_path]);
        upsertMessage(row);
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "room_pins" }, function () { loadPin(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "room_reactions" }, function (payload) {
        var row = (payload.new && payload.new.message_id) ? payload.new : payload.old;
        if (!row) return;
        applyReaction(row, payload.eventType);
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages" }, function (payload) {
        var row = payload.new;
        if (!row) return;
        state.byId[row.id] = row;
        var node = el.messages.querySelector('[data-id="' + String(row.id) + '"]');
        if (node && row.deleted_at) node.replaceWith(buildRow(row));
      })
      .subscribe();
  }

  function startPresence() {
    if (state.presenceChannel) sb.removeChannel(state.presenceChannel);
    state.presenceChannel = sb.channel("room-presence", {
      config: { presence: { key: state.me.id } }
    });
    state.presenceChannel
      .on("presence", { event: "sync" }, function () {
        state.online = {};
        var snapshot = state.presenceChannel.presenceState();
        Object.keys(snapshot).forEach(function (key) {
          var entries = snapshot[key];
          if (entries && entries.length) state.online[key] = true;
        });
        renderPresence();
      })
      .subscribe(async function (status) {
        if (status === "SUBSCRIBED") {
          await state.presenceChannel.track({ name: state.me.display_name, at: Date.now() });
        }
      });
  }

  function renderPresence() {
    var ids = Object.keys(state.members);
    var online = ids.filter(function (id) { return state.online[id]; });
    var names = online.map(function (id) { return state.members[id].display_name; });
    if (el.presence) el.presence.textContent = names.length ? "Private room" : "";
    if (!el.presenceBar) return;
    el.presenceBar.innerHTML = "";
    var shown = 0;
    ids.forEach(function (id) {
      var m = state.members[id];
      var live = !!state.online[id];
      var last = state.lastSeen[id];
      if (!live && !last) return;
      var chip = document.createElement("div");
      chip.className = "chip" + (live ? "" : " offline");
      var av = document.createElement("span");
      av.className = "avatar-sm";
      av.style.background = colorFor(m.username);
      av.textContent = initials(m.display_name);
      var nm = document.createElement("span");
      nm.textContent = state.me && id === state.me.id ? "You" : m.display_name;
      chip.appendChild(av);
      chip.appendChild(nm);
      if (!live && last) {
        var seen = document.createElement("span");
        seen.className = "seen";
        seen.textContent = "\u00b7 " + agoLabel(last);
        chip.appendChild(seen);
      }
      var dot = document.createElement("span");
      dot.className = "dot" + (live ? "" : " off");
      chip.appendChild(dot);
      el.presenceBar.appendChild(chip);
      shown++;
    });
    el.presenceBar.hidden = shown === 0;
  }

  function agoLabel(ts) {
    var diff = Date.now() - ts;
    if (diff < 60000) return "now";
    var mins = Math.floor(diff / 60000);
    if (mins < 60) return mins + "m";
    var hours = Math.floor(mins / 60);
    if (hours < 24) return hours + "h";
    return Math.floor(hours / 24) + "d";
  }

  /* ---------- typing indicator ---------- */

  function startTyping() {
    if (state.typingChannel) sb.removeChannel(state.typingChannel);
    state.typingChannel = sb.channel("room-typing", { config: { broadcast: { self: false } } });
    state.typingChannel
      .on("broadcast", { event: "typing" }, function (payload) {
        var data = payload && payload.payload ? payload.payload : null;
        if (!data || !data.id) return;
        if (state.me && data.id === state.me.id) return;
        state.typing[data.id] = Date.now() + 4000;
        renderTyping();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "room_typing" }, function (payload) {
        var row = payload.new;
        if (!row || !row.member) return;
        if (state.me && row.member === state.me.id) return;
        var until = new Date(row.until).getTime();
        if (!until || until < Date.now()) {
          delete state.typing[row.member];
        } else {
          state.typing[row.member] = until;
        }
        renderTyping();
      })
      .subscribe();
  }

  var lastTypingPing = 0;
  function pingTyping() {
    if (!state.typingChannel || !state.me) return;
    var now = Date.now();
    if (now - lastTypingPing < 1800) return;
    lastTypingPing = now;
    state.typingChannel.send({ type: "broadcast", event: "typing", payload: { id: state.me.id } });
  }

  function renderTyping() {
    if (!el.typing) return;
    var now = Date.now();
    Object.keys(state.typing).forEach(function (id) {
      if (!(state.typing[id] > now)) delete state.typing[id];
    });
    var active = Object.keys(state.typing);
    if (!active.length) {
      el.typing.hidden = true;
      el.typing.textContent = "";
      return;
    }
    var names = active.map(function (id) { return memberFor(id).display_name; });
    el.typing.textContent = names.join(", ") + (names.length === 1 ? " is typing…" : " are typing…");
    el.typing.hidden = false;
    clearTimeout(renderTyping.timer);
    renderTyping.timer = setTimeout(renderTyping, 1200);
  }

  /* ---------- media ---------- */

  async function ensureSigned(paths) {
    var need = (paths || []).filter(function (p) { return p && !state.signed[p]; });
    if (!need.length) return;
    var res = await sb.storage.from(BUCKET).createSignedUrls(need, SIGNED_TTL);
    if (res.error) { toast("Could not open the attachments."); return; }
    (res.data || []).forEach(function (item) {
      if (item && item.signedUrl && !item.error) state.signed[item.path] = item.signedUrl;
    });
  }

  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("Could not read that photo.")); };
      img.src = url;
    });
  }

  async function shrinkImage(file) {
    if (file.type === "image/gif") return file;
    if (file.size <= 500 * 1024) return file;
    try {
      var img = await loadImage(file);
      var max = 1600;
      var scale = Math.min(1, max / Math.max(img.width, img.height));
      var canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#0B1220";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, "image/jpeg", 0.86); });
      if (blob && blob.size < file.size) return blob;
      return file;
    } catch (err) {
      return file;
    }
  }

  function safeName(name) {
    return String(name || "file").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(-40);
  }

  function extensionFor(file, fallback) {
    var type = (file && file.type) || "";
    var map = {
      "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif",
      "image/heic": "heic", "video/mp4": "mp4", "video/quicktime": "mov",
      "video/webm": "webm", "video/x-matroska": "mkv"
    };
    if (map[type]) return map[type];
    var name = (file && file.name) || "";
    var dot = name.lastIndexOf(".");
    if (dot > -1 && name.length - dot <= 6) return name.slice(dot + 1).toLowerCase();
    return fallback;
  }

  function handleFiles(fileList) {
    if (!fileList || !fileList.length) return;
    Array.prototype.slice.call(fileList).forEach(function (file) { uploadAndSend(file); });
  }

  async function uploadAndSend(file) {
    var isImage = /^image\//.test(file.type);
    var isVideo = /^video\//.test(file.type);
    var kind = isImage ? "image" : isVideo ? "video" : "file";
    var limit = isVideo ? MAX_VIDEO_BYTES : MAX_FILE_BYTES;
    if (file.size > limit) { toast("That file is too big. Keep it under " + Math.round(limit / (1024 * 1024)) + " MB."); return; }

    var tempId = "u" + Date.now() + Math.random().toString(16).slice(2);
    var localUrl = URL.createObjectURL(file);
    addPending({
      id: tempId,
      sender: state.me.id,
      body: "",
      media_type: kind,
      media_name: file.name,
      created_at: new Date().toISOString(),
      local_url: localUrl
    });

    try {
      var payload = isImage ? await shrinkImage(file) : file;
      var ext = extensionFor(payload, isImage ? "jpg" : isVideo ? "mp4" : "bin");
      var path = state.me.id + "/" + Date.now() + "-" + safeName(file.name || ("clip." + ext));
      if (!/\.[a-z0-9]+$/.test(path)) path += "." + ext;

      var up = await sb.storage.from(BUCKET).upload(path, payload, {
        contentType: payload.type || file.type || "application/octet-stream",
        upsert: false,
        cacheControl: "3600"
      });
      if (up.error) throw up.error;

      var ins = await sb.from("messages").insert({
        sender: state.me.id,
        media_path: path,
        media_type: kind,
        media_name: file.name || path.split("/").pop(),
        reply_to: state.replyTo ? state.replyTo.id : null
      }).select("id, sender, body, media_path, media_type, media_name, created_at, reply_to, deleted_at").single();
      if (ins.error) throw ins.error;

      await ensureSigned([path]);
      removePending(tempId);
      clearReply();
      upsertMessage(ins.data);
    } catch (err) {
      removePending(tempId);
      toast("Upload failed: " + ((err && err.message) || "please try again"));
    } finally {
      URL.revokeObjectURL(localUrl);
    }
  }

  /* ---------- sending text ---------- */

  async function sendText() {
    var text = el.input.value.trim();
    if (!text || !state.me) return;
    el.input.value = "";
    autoGrow();

    var tempId = "t" + Date.now();
    addPending({ id: tempId, sender: state.me.id, body: text, created_at: new Date().toISOString() });

    var res = await sb.from("messages").insert({
      sender: state.me.id,
      body: text,
      reply_to: state.replyTo ? state.replyTo.id : null
    })
      .select("id, sender, body, media_path, media_type, media_name, created_at, reply_to, deleted_at").single();

    if (res.error) {
      removePending(tempId);
      toast("Message not sent: " + res.error.message);
      return;
    }
    removePending(tempId);
    clearReply();
    upsertMessage(res.data);
  }

  function autoGrow() {
    el.input.style.height = "auto";
    el.input.style.height = Math.min(el.input.scrollHeight, 132) + "px";
  }

  /* ---------- rendering ---------- */

  function bumpUnread(fromOther) {
    if (!fromOther) return;
    state.unread = (state.unread || 0) + 1;
    document.title = "(" + state.unread + ") Tech4U Room";
  }

  function clearUnread() {
    state.unread = 0;
    document.title = "Tech4U Room";
  }

  async function upsertMessage(row) {
    if (!row) return;
    if (el.messages.querySelector('[data-id="' + String(row.id) + '"]')) return;
    if (row.reply_to && !state.byId[row.reply_to]) {
      var parentRes = await sb.from("messages")
        .select("id, sender, body, media_type, media_name, created_at")
        .eq("id", row.reply_to)
        .maybeSingle();
      if (!parentRes.error && parentRes.data) state.byId[parentRes.data.id] = parentRes.data;
    }
    state.byId[row.id] = row;
    var empty = el.messages.querySelector(".empty");
    if (empty) empty.remove();
    var stick = nearBottom();
    var isStatus = !!parseStatus(row);
    appendMessage(row);
    scrollToBottom(stick || !state.userScrolled);
    if (!isStatus && document.hidden && state.me && row.sender !== state.me.id) bumpUnread(true);
  }

  function addPending(message) {
    state.pending[message.id] = message;
    state.userScrolled = false;
    appendMessage(message, true);
    scrollToBottom(true);
  }

  function removePending(id) {
    delete state.pending[id];
    var node = el.messages.querySelector('[data-id="' + String(id) + '"]');
    if (node) node.remove();
  }

  function appendDay(label) {
    var chip = document.createElement("div");
    chip.className = "day";
    chip.textContent = label;
    el.messages.appendChild(chip);
  }

  function appendMessage(message, isPending) {
    var status = parseStatus(message);
    if (status) {
      state.videoStatus = status;
      renderStatusChip();
      return null;
    }
    var when = new Date(message.created_at);
    var label = dayLabel(when);
    if (label !== state.lastDay) {
      appendDay(label);
      state.lastDay = label;
    }
    var row = buildRow(message, isPending);
    el.messages.appendChild(row);
    if (!isPending) renderReactions(message.id);
    return row;
  }

  function canDelete(message) {
    if (!state.me) return false;
    if (message.sender === state.me.id) return true;
    return state.me.username === "loay";
  }

  function buildRow(message, isPending) {
    var when = new Date(message.created_at);
    var member = memberFor(message.sender);
    var mine = state.me && message.sender === state.me.id;
    var gone = !!message.deleted_at;
    state.byId[message.id] = message;
    if (message.created_at) {
      var seenAt = new Date(message.created_at).getTime();
      if (!state.lastSeen[message.sender] || seenAt > state.lastSeen[message.sender]) {
        state.lastSeen[message.sender] = seenAt;
      }
    }

    var mentionMe = false;
    if (!mine && state.me && message.body) {
      var handle = String(state.me.username).replace(/[^a-z0-9_]/gi, "");
      if (handle) {
        mentionMe = new RegExp("@" + handle + "\\b", "i").test(message.body);
      }
    }

    var row = document.createElement("div");
    row.className = "row" + (mine ? " mine" : "") + (isPending ? " pending" : "") + (mentionMe ? " for-me" : "");
    row.dataset.id = String(message.id);

    var avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.style.background = colorFor(member.username);
    avatar.textContent = initials(member.display_name);
    avatar.title = member.display_name;

    var stack = document.createElement("div");
    stack.className = "stack";

    if (!mine) {
      var who = document.createElement("div");
      who.className = "who";
      who.textContent = member.display_name;
      stack.appendChild(who);
    }

    if (mentionMe) {
      var forYou = document.createElement("div");
      forYou.className = "for-you";
      forYou.textContent = "for you";
      stack.appendChild(forYou);
    }

    if (gone) {
      var tomb = document.createElement("div");
      tomb.className = "bubble tombstone";
      tomb.textContent = "This message was deleted";
      stack.appendChild(tomb);
    } else {
      if (message.reply_to && state.byId[message.reply_to]) {
        var parentMsg = state.byId[message.reply_to];
        var quote = document.createElement("button");
        quote.type = "button";
        quote.className = "quote";
        quote.title = "Go to the quoted message";
        var quoteWho = document.createElement("strong");
        quoteWho.textContent = memberFor(parentMsg.sender).display_name;
        var quoteText = document.createElement("span");
        quoteText.textContent = snippet(parentMsg);
        quote.appendChild(quoteWho);
        quote.appendChild(quoteText);
        quote.addEventListener("click", function () { jumpTo(parentMsg.id); });
        stack.appendChild(quote);
      }

      if (message.media_type) {
        stack.appendChild(buildMedia(message, isPending, function () {
          scrollToBottom(!state.userScrolled);
        }));
      }

      if (message.body) {
        var bubble = document.createElement("div");
        bubble.className = "bubble";
        appendRichText(bubble, message.body);
        stack.appendChild(bubble);
      }
    }

    var meta = document.createElement("div");
    meta.className = "meta";
    if (isPending) {
      var spinner = document.createElement("span");
      spinner.className = "spinner";
      meta.appendChild(spinner);
      meta.appendChild(document.createTextNode("Sending…"));
    } else {
      meta.appendChild(document.createTextNode(clock(when)));
      if (!gone) {
        var reactBtn = document.createElement("button");
        reactBtn.type = "button";
        reactBtn.className = "react-btn";
        reactBtn.textContent = "\u263a";
        reactBtn.title = "React to this message";
        reactBtn.setAttribute("aria-label", "React to this message");
        reactBtn.addEventListener("click", function (event) {
          event.stopPropagation();
          openReactionPicker(message.id, reactBtn);
        });
        meta.appendChild(reactBtn);
        var pinBtn = document.createElement("button");
        pinBtn.type = "button";
        pinBtn.className = "pin-btn";
        pinBtn.textContent = "\ud83d\udccc";
        pinBtn.title = "Pin this message";
        pinBtn.setAttribute("aria-label", "Pin this message");
        pinBtn.addEventListener("click", function () { pinMessage(message); });
        meta.appendChild(pinBtn);
        var rep = document.createElement("button");
        rep.type = "button";
        rep.className = "reply-btn";
        rep.textContent = "\u21a9";
        rep.title = "Reply to this message";
        rep.setAttribute("aria-label", "Reply to this message");
        rep.addEventListener("click", function () { setReply(message); });
        meta.appendChild(rep);
      }
      if (!gone && canDelete(message)) {
        var del = document.createElement("button");
        del.type = "button";
        del.className = "del";
        del.textContent = "\u2715";
        del.title = "Delete message";
        del.setAttribute("aria-label", "Delete message");
        del.dataset.armed = "0";
        del.addEventListener("click", function () {
          requestDelete(message, row, del);
        });
        meta.appendChild(del);
      }
    }
    stack.appendChild(meta);

    var reactions = document.createElement("div");
    reactions.className = "reactions";
    reactions.dataset.role = "reactions";
    reactions.hidden = true;
    stack.appendChild(reactions);

    row.appendChild(avatar);
    row.appendChild(stack);
    return row;
  }

  function buildMedia(message, isPending, onGrow) {
    var wrap = document.createElement("div");
    wrap.className = "bubble-media";
    var url = isPending ? message.local_url : state.signed[message.media_path];

    if (!url) {
      wrap.classList.add("loading");
      wrap.textContent = message.media_type === "video" ? "Loading video…" : message.media_type === "file" ? "Loading file…" : "Loading photo…";
      return wrap;
    }

    if (message.media_type === "file") {
      var chip = document.createElement("a");
      chip.className = "file-chip";
      chip.href = url;
      chip.target = "_blank";
      chip.rel = "noopener noreferrer";
      var chipIcon = document.createElement("span");
      chipIcon.className = "file-icon";
      chipIcon.textContent = "\ud83d\udcc4";
      var chipName = document.createElement("span");
      chipName.className = "file-name";
      chipName.textContent = message.media_name || "File";
      chip.appendChild(chipIcon);
      chip.appendChild(chipName);
      return chip;
    }

    if (message.media_type === "video") {
      var video = document.createElement("video");
      video.controls = true;
      video.playsInline = true;
      video.preload = "metadata";
      video.src = url + (isPending ? "" : "#t=0.1");
      video.addEventListener("loadeddata", function () { if (onGrow) onGrow(); });
      wrap.appendChild(video);
    } else {
      var img = document.createElement("img");
      img.src = url;
      img.alt = message.media_name || "Photo";
      img.loading = "lazy";
      img.addEventListener("load", function () { if (onGrow) onGrow(); });
      img.addEventListener("click", function () {
        openLightbox(url, message.media_type, message.media_name);
      });
      wrap.appendChild(img);
    }
    return wrap;
  }

  function memberByUsername(username) {
    var ids = Object.keys(state.members);
    for (var i = 0; i < ids.length; i++) {
      if (String(state.members[ids[i]].username).toLowerCase() === username) return state.members[ids[i]];
    }
    return null;
  }

  function appendRichText(container, text) {
    var pattern = /(https?:\/\/[^\s<]+)|(^|[\s(])@([a-z0-9_]{2,20})/gi;
    var last = 0;
    var match;
    while ((match = pattern.exec(text)) !== null) {
      var start = match.index;
      if (start > last) container.appendChild(document.createTextNode(text.slice(last, start)));
      if (match[1]) {
        var link = document.createElement("a");
        link.href = match[1];
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = match[1];
        container.appendChild(link);
        last = start + match[1].length;
      } else {
        if (match[2]) container.appendChild(document.createTextNode(match[2]));
        var handle = match[3].toLowerCase();
        var span = document.createElement("span");
        span.className = "mention";
        span.textContent = "@" + match[3];
        var member = memberByUsername(handle);
        if (member) span.title = member.display_name;
        if (state.me && handle === String(state.me.username).toLowerCase()) span.classList.add("me");
        container.appendChild(span);
        last = start + match[0].length;
      }
    }
    if (last < text.length) container.appendChild(document.createTextNode(text.slice(last)));
  }

  /* ---------- mention autocomplete ---------- */

  function currentMentionQuery() {
    var input = el.input;
    var pos = input.selectionStart == null ? input.value.length : input.selectionStart;
    var upto = input.value.slice(0, pos);
    var m = /(?:^|\s)@([a-z0-9_]*)$/i.exec(upto);
    if (!m) return null;
    return { query: m[1].toLowerCase(), start: pos - m[1].length - 1, end: pos };
  }

  function updateMentionMenu() {
    if (!el.mentionMenu) return;
    var q = currentMentionQuery();
    var ids = Object.keys(state.members);
    var hits = !q ? [] : ids.map(function (id) { return state.members[id]; })
      .filter(function (m) { return String(m.username).toLowerCase().indexOf(q.query) === 0; });
    el.mentionMenu.innerHTML = "";
    if (q && q.query !== state.mentionQuery) state.mentionIndex = 0;
    state.mentionQuery = q ? q.query : null;
    state.mentionHits = hits;
    if (!hits.length) { el.mentionMenu.hidden = true; return; }
    if (state.mentionIndex >= hits.length) state.mentionIndex = 0;
    hits.forEach(function (m, idx) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "mention-item";
      var av = document.createElement("span");
      av.className = "avatar-sm";
      av.style.background = colorFor(m.username);
      av.textContent = initials(m.display_name);
      var nm = document.createElement("span");
      nm.textContent = "@" + m.username;
      b.appendChild(av);
      b.appendChild(nm);
      b.addEventListener("click", function () { applyMention(q, m.username); });
      b.addEventListener("mouseenter", function () {
        state.mentionIndex = idx;
        paintMentionActive();
      });
      el.mentionMenu.appendChild(b);
    });
    paintMentionActive();
    el.mentionMenu.hidden = false;
  }

  function mentionMenuOpen() {
    return !!(el.mentionMenu && !el.mentionMenu.hidden && state.mentionHits && state.mentionHits.length);
  }

  function paintMentionActive() {
    if (!el.mentionMenu) return;
    var items = el.mentionMenu.querySelectorAll(".mention-item");
    for (var i = 0; i < items.length; i++) {
      if (i === state.mentionIndex) items[i].classList.add("active");
      else items[i].classList.remove("active");
    }
  }

  function moveMention(delta) {
    var n = state.mentionHits.length;
    if (!n) return;
    state.mentionIndex = (state.mentionIndex + delta + n) % n;
    paintMentionActive();
  }

  function acceptMention() {
    var q = currentMentionQuery();
    if (!q || !mentionMenuOpen()) return;
    var m = state.mentionHits[state.mentionIndex] || state.mentionHits[0];
    applyMention(q, m.username);
  }

  function applyMention(q, username) {
    var input = el.input;
    var before = input.value.slice(0, q.start);
    var after = input.value.slice(q.end);
    var token = "@" + username + " ";
    input.value = before + token + after;
    var pos = before.length + token.length;
    input.focus();
    try { input.setSelectionRange(pos, pos); } catch (e) {}
    el.mentionMenu.hidden = true;
    el.mentionMenu.innerHTML = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function openLightbox(url, type, name) {
    el.lightboxBody.innerHTML = "";
    var node;
    if (type === "video") {
      node = document.createElement("video");
      node.controls = true;
      node.autoplay = true;
      node.src = url;
    } else {
      node = document.createElement("img");
      node.src = url;
      node.alt = name || "Photo";
    }
    el.lightboxBody.appendChild(node);
    el.lightboxDownload.href = url;
    el.lightboxDownload.setAttribute("download", name || "tech4u-file");
    el.lightbox.hidden = false;
  }

  function closeLightbox() {
    el.lightboxBody.innerHTML = "";
    el.lightbox.hidden = true;
  }

  sb.auth.onAuthStateChange(function (event, session) {
    if (event === "TOKEN_REFRESHED" && session && localStorage.getItem(REMEMBER_KEY)) {
      localStorage.setItem(REMEMBER_KEY, JSON.stringify({ access_token: session.access_token, refresh_token: session.refresh_token }));
    }
    if (event === "SIGNED_OUT") {
      localStorage.removeItem(REMEMBER_KEY);
    }
  });

  document.addEventListener("DOMContentLoaded", boot);
})();
