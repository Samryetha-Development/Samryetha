import { useAnimatedTabs } from "./lib/use-animated-tabs";
import { reducedMotion } from "./lib/prefs";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppShell } from "./app-shell";
import { api, ApiError, type AuthorRef, type ConversationSummary, type DirectMessage, type NotificationDTO } from "./lib/api";
import { useAuth } from "./lib/auth";
import { timeAgo, useI18n } from "./lib/i18n";
import { ReportButton } from "./report-button";

type InboxTab = "messages" | "notifications";

export function InboxPage() {
  const { user, loading } = useAuth();
  const { locale, t } = useI18n();
  const { active: activeTab, committed: tab, phase: tabPhase, setActive: setTab } = useAnimatedTabs<InboxTab>({ initial: "messages", duration: 125, reduceMotion: () => reducedMotion(user) });

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [conversationsError, setConversationsError] = useState<string | null>(null);
  const [activeConvId, setActiveConvId] = useState<number | null>(null);
  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [nextMessageCursor, setNextMessageCursor] = useState<number | null>(null);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [userReported, setUserReported] = useState(false);
  const [otherUser, setOtherUser] = useState<AuthorRef | null>(null);
  const [reply, setReply] = useState("");

  const [notifs, setNotifs] = useState<NotificationDTO[]>([]);
  const [notifsError, setNotifsError] = useState<string | null>(null);
  const [newTo, setNewTo] = useState<string | null>(null);
  const [newBody, setNewBody] = useState("");
  const [messageError, setMessageError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const openRequest = useRef(0);
  const userIdentity = useRef(user?.id);
  userIdentity.current = user?.id;

  // 消息列表和输入框都在文档流里，页面整体高度随消息数增长，真正的滚动容器是 window
  // （.message-list 的 overflow-y 从不产生内部滚动）。所以这里记「这次消息变更后该滚到哪」：
  // - latest：打开会话 / 发送成功后，把最后一条消息和输入框滚进视口；
  // - preserve：加载更早消息时，保持当前视口位置不跳。
  const scrollIntent = useRef<"latest" | "preserve" | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const composeRef = useRef<HTMLFormElement>(null);
  const prevListHeight = useRef(0);

  const scrollToLatest = () => {
    const compose = composeRef.current;
    if (!compose) return;
    // instant：html 全局 scroll-behavior: smooth，不显式 instant 会被动画拖成「慢慢滚」。
    const overflow = compose.getBoundingClientRect().bottom - (window.innerHeight - 12);
    if (overflow > 0) window.scrollTo({ top: window.scrollY + overflow, behavior: "instant" });
  };

  useLayoutEffect(() => {
    const intent = scrollIntent.current;
    if (!intent || messages.length === 0) return;
    scrollIntent.current = null;
    if (intent === "latest") {
      scrollToLatest();
      return;
    }
    const list = listRef.current;
    const delta = list ? list.scrollHeight - prevListHeight.current : 0;
    if (delta > 0) window.scrollTo({ top: window.scrollY + delta, behavior: "instant" });
  }, [messages]);

  const loadConversations = async () => {
    const identity = userIdentity.current;
    try {
      const d = await api.messages.conversations();
      if (identity !== userIdentity.current) return;
      setConversations(d.items);
      setConversationsError(null);
    } catch {
      if (identity !== userIdentity.current) return;
      setConversationsError(t("inbox.loadConvFail"));
    }
  };

  const loadNotifications = async () => {
    const identity = userIdentity.current;
    try {
      const d = await api.notifications.list();
      if (identity !== userIdentity.current) return;
      setNotifs(d.items);
      setNotifsError(null);
    } catch {
      if (identity !== userIdentity.current) return;
      setNotifsError(t("inbox.loadNotifFail"));
    }
  };

  useEffect(() => {
    openRequest.current++;
    setConversations([]); setNotifs([]); setMessages([]); setOtherUser(null); setActiveConvId(null);
    setReply(""); setNewBody(""); setNewTo(null); setNextMessageCursor(null); setMessageError(null);
    setConversationsError(null); setNotifsError(null); setLoadingMessages(false); setLoadingOlder(false);
    scrollIntent.current = null; prevListHeight.current = 0;
    if (!user) return;
    setNewTo(new URLSearchParams(window.location.search).get("to"));
    void loadConversations();
    void loadNotifications();
    return () => { openRequest.current++; };
  }, [user?.id]);


  const openConversation = async (id: number, options: { soft?: boolean } = {}) => {
    const request = ++openRequest.current;
    setActiveConvId(id);
    // 软刷新（发送后重载）保留已显示的消息：清空会让整页高度骤缩、浏览器把
    // window.scrollY 夹回 0，用户就"发完消息回到顶部"了。
    if (!options.soft) {
      setMessages([]); setOtherUser(null); setReply(""); setNextMessageCursor(null); setUserReported(false);
      setLoadingMessages(true);
    }
    setLoadingOlder(false);
    setMessageError(null);
    try {
      const d = await api.messages.list(id);
      if (request !== openRequest.current) return;
      scrollIntent.current = "latest";
      setMessages(d.items);
      setNextMessageCursor(d.nextCursor ?? null);
      setOtherUser(d.otherUser);
      await api.messages.markRead(id);
      if (request !== openRequest.current) return;
      void loadConversations();
    } catch (err) {
      if (request !== openRequest.current) return;
      setMessageError(err instanceof ApiError ? err.message : t("inbox.loadThreadFail"));
    } finally {
      if (request === openRequest.current) setLoadingMessages(false);
    }
  };

  const loadOlderMessages = async () => {
    if (!activeConvId || !nextMessageCursor || loadingOlder || loadingMessages) return;
    const request = openRequest.current;
    setLoadingOlder(true); setMessageError(null);
    prevListHeight.current = listRef.current?.scrollHeight ?? 0;
    try {
      const data = await api.messages.list(activeConvId, nextMessageCursor);
      if (request !== openRequest.current) return;
      scrollIntent.current = "preserve";
      setMessages((current) => [...data.items, ...current]);
      setNextMessageCursor(data.nextCursor ?? null);
    } catch (error) {
      if (request === openRequest.current) setMessageError(error instanceof ApiError ? error.message : t("inbox.loadThreadFail"));
    } finally { if (request === openRequest.current) setLoadingOlder(false); }
  };

  const sendMessage = async () => {
    if (!otherUser || !reply.trim() || !activeConvId || sending) return;
    setSending(true);
    const request = openRequest.current;
    setMessageError(null);
    try {
      await api.messages.send({ username: otherUser.username, body: reply.trim() });
      if (request !== openRequest.current) return;
      setReply("");
      await openConversation(activeConvId, { soft: true });
    } catch (err) {
      if (request !== openRequest.current) return;
      setMessageError(err instanceof ApiError ? err.message : t("inbox.sendFail"));
    } finally {
      setSending(false);
    }
  };

  const sendNew = async () => {
    // 新会话：给 ?to 指定的用户发第一条私信，成功后打开该会话
    // New conversation: send the first message to the ?to user, then open it
    if (!newTo || !newBody.trim() || sending) return;
    setSending(true);
    const identity = userIdentity.current;
    setMessageError(null);
    try {
      const d = await api.messages.send({ username: newTo, body: newBody.trim() });
      if (identity !== userIdentity.current) return;
      setNewBody("");
      setNewTo(null);
      const destination = new URL(window.location.href);
      destination.searchParams.delete("to");
      window.history.replaceState(window.history.state, "", `${destination.pathname}${destination.search}${destination.hash}`);
      void loadConversations();
      await openConversation(d.conversationId);
    } catch (err) {
      if (identity !== userIdentity.current) return;
      setMessageError(err instanceof ApiError ? err.message : t("inbox.sendFail"));
    } finally {
      setSending(false);
    }
  };

  // 标记单条已读：失败必须可见。
  //
  // 早前用 .catch(() => undefined) 吞掉错误，用户点开通知后界面上仍是未读，
  // 却没有任何提示——"操作看起来成功、实际没生效"是这里最糟的失败模式。
  const openNotification = async (n: NotificationDTO) => {
    setNotifsError(null);
    try {
      await api.notifications.markRead(n.id);
      // 刷新列表用显式 void：这里是有意"发出即不管"（列表自身的失败会在 loadNotifications 内提示）。
      // Refresh the list with an explicit void: this is a deliberate fire-and-forget (loadNotifications reports its own failure).
      void loadNotifications();
    } catch {
      setNotifsError(t("inbox.markReadFail"));
    }
  };

  // 全部标记已读：同样不能静默失败（早前没有 try/catch，
  // 失败会产生未处理的 rejection，界面毫无反应）。
  const markAllRead = async () => {
    setNotifsError(null);
    try {
      await api.notifications.markAllRead();
      // 同上：显式 void 标明"有意不等待"，同时满足 no-floating-promises。
      // Same as above: the explicit void marks deliberate fire-and-forget and keeps no-floating-promises quiet.
      void loadNotifications();
    } catch {
      setNotifsError(t("inbox.markAllReadFail"));
    }
  };

  if (!loading && !user) {
    return <AppShell><div className="empty-state">{t("inbox.signInToView")} <a className="sender" href="/login">{t("inbox.signIn")}</a></div></AppShell>;
  }

  return (
    <AppShell current="inbox">
      <main className="shell inbox-layout">
        <header className="inbox-header">
          <h1 className="feed-title">{t("inbox.title")}</h1>
          <div className="inbox-tabs" role="tablist">
            <button className={`inbox-tab ${activeTab === "messages" ? "active" : ""}`} role="tab" aria-selected={activeTab === "messages"} onClick={() => setTab("messages")}>{t("inbox.messages")}</button>
            <button className={`inbox-tab ${activeTab === "notifications" ? "active" : ""}`} role="tab" aria-selected={activeTab === "notifications"} onClick={() => setTab("notifications")}>{t("inbox.notifications")}</button>
          </div>
        </header>

        <div className={`tab-content-fade ${tabPhase}`}>
        {tab === "messages" && (
          <>
            {newTo && (
              <form className="new-message" onSubmit={(e) => { e.preventDefault(); void sendNew(); }}>
                <div className="new-message-head">
                  <strong>{t("inbox.newMessageTo", { name: newTo })}</strong>
                  <button type="button" className="action-btn" onClick={() => { setNewTo(null); setNewBody(""); }}>{t("inbox.cancel")}</button>
                </div>
                <textarea value={newBody} onChange={(e) => setNewBody(e.target.value)} rows={3} maxLength={5000} placeholder={t("inbox.firstMessage")} autoFocus />
                {messageError && <p className="form-error" role="alert">{messageError}</p>}
                <button className="primary-action" type="submit" disabled={sending || !newBody.trim()}>{sending ? t("inbox.sending") : t("inbox.send")}</button>
              </form>
            )}
          <div className="inbox-messages">
            <aside className="conversation-list">
              {conversationsError ? (
                <div className="empty-state">{conversationsError} <button type="button" className="action-btn" onClick={() => void loadConversations()}>{t("common.retry")}</button></div>
              ) : conversations.length === 0 ? (
                <div className="empty-state">{t("inbox.noMessages")}</div>
              ) : conversations.map((c) => (
                <button key={c.id} type="button" className={`conversation-item ${activeConvId === c.id ? "active" : ""}`} onClick={() => void openConversation(c.id)}>
                  <span className="conversation-name">{c.otherUser.displayName} <small>@{c.otherUser.handle}</small></span>
                  <span className="conversation-preview">{c.lastMessage ? c.lastMessage.body : t("inbox.sayHi")}</span>
                  {c.unreadCount > 0 && <span className="badge">{c.unreadCount}</span>}
                </button>
              ))}
            </aside>

            <section className="conversation-thread">
              {activeConvId == null ? (
                <div className="empty-state">{t("inbox.selectConv")}</div>
              ) : (
                <>
                  <div className="conversation-thread-head">{otherUser && <><strong>{otherUser.displayName}</strong><ReportButton targetType="user" targetId={otherUser.id} className="action-btn" onReported={() => setUserReported(true)} /></>}</div>
                  {userReported && <p role="status">{t("report.userSubmitted")}</p>}
                  <div className="message-list" ref={listRef}>
                    {loadingMessages && <p role="status">{t("common.loading")}</p>}
                    {nextMessageCursor && <button type="button" className="action-btn" disabled={loadingOlder || loadingMessages} onClick={() => void loadOlderMessages()}>{t(loadingOlder ? "common.loading" : "inbox.loadOlder")}</button>}
                    {messages.map((m) => (
                      <div key={m.id} className={`message ${m.senderId === user?.id ? "mine" : "theirs"}`}>
                        <span className="message-body">{m.body}</span>
                        <small className="message-time">{timeAgo(m.createdAt, locale)}</small>
                      </div>
                    ))}
                  </div>
                  <form className="message-compose" ref={composeRef} onSubmit={(e) => { e.preventDefault(); void sendMessage(); }}>
                    {messageError && <p className="form-error" role="alert">{messageError}</p>}
                    <textarea value={reply} onChange={(e) => setReply(e.target.value)} rows={2} maxLength={5000} placeholder={t("inbox.writeMessage")} />
                    <button className="primary-action" type="submit" disabled={sending || loadingMessages || !otherUser || !reply.trim()}>{sending ? t("inbox.sending") : t("inbox.send")}</button>
                  </form>
                </>
              )}
            </section>
          </div>
          </>
        )}

        {tab === "notifications" && (
          <div className="inbox-notifications">
            <div className="inbox-notif-head">
              <button type="button" className="action-btn" onClick={() => void markAllRead()}>{t("inbox.markAllRead")}</button>
            </div>
            <div className="notification-list">
              {notifsError ? (
                <div className="empty-state">{notifsError} <button type="button" className="action-btn" onClick={() => void loadNotifications()}>{t("common.retry")}</button></div>
              ) : notifs.length === 0 ? (
                <div className="empty-state">{t("inbox.noNotifs")}</div>
              ) : notifs.map((n) => (
                n.discussionId ? (
                  <a key={n.id} className={`notification-item ${n.isRead ? "read" : "unread"}`} href={`/d/${n.discussionId}`} onClick={() => void openNotification(n)}>
                    <span className="notification-type">{n.type}</span>
                    <span className="notification-body">{n.body ?? (n.actor ? n.actor.displayName : "")}</span>
                    <small>{timeAgo(n.createdAt, locale)}</small>
                  </a>
                ) : (
                  <button key={n.id} type="button" className={`notification-item ${n.isRead ? "read" : "unread"}`} onClick={() => void openNotification(n)}>
                    <span className="notification-type">{n.type}</span>
                    <span className="notification-body">{n.body ?? (n.actor ? n.actor.displayName : "")}</span>
                    <small>{timeAgo(n.createdAt, locale)}</small>
                  </button>
                )
              ))}
            </div>
          </div>
        )}
        </div>
      </main>
    </AppShell>
  );
}
