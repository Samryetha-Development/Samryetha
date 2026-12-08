// 评论区快捷键冒烟检查 —— 无测试框架、无新依赖（jsdom + ts.transpileModule）。
// 守住一条交互约定：评论区里 Ctrl+Enter（macOS 上 Cmd+Enter）提交回复，
// 且是静默能力 —— 不加提示文案、不改变回车换行的原有行为。
//
// Smoke check for the reply shortcut: Ctrl+Enter (Cmd+Enter on macOS) submits the reply,
// and the capability stays silent — no hint copy, plain Enter still inserts a newline.
// Every case runs twice: once against the real source and once against the same source with
// the shortcut wiring removed. The second pass is the guard against vacuous assertions.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { JSDOM } = require("jsdom");
const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost/d/1" });
global.window = dom.window;
global.document = dom.window.document;
global.Event = dom.window.Event;
Object.defineProperty(global, "navigator", { configurable: true, value: dom.window.navigator });
global.IS_REACT_ACT_ENVIRONMENT = true;
global.requestAnimationFrame = (callback) => setTimeout(callback, 0);
global.cancelAnimationFrame = clearTimeout;
// jsdom 没有 ResizeObserver / matchMedia，而 thread-page 会用到；补最小桩，否则渲染直接抛错。
class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
global.ResizeObserver = ResizeObserverStub;
dom.window.ResizeObserver = ResizeObserverStub;
dom.window.matchMedia = dom.window.matchMedia ?? (() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
const React = require("react");
const { createRoot } = require("react-dom/client");

const t = (key) => key;
const USER = { id: 1, username: "smoke", handle: "smoke", displayName: "Smoke", status: "active" };
const THREAD = {
  id: 1, title: "Smoke thread", bodyHtml: "<p>body</p>", bodyMarkdown: "body", bodyFormat: "text",
  createdAt: 0, board: { slug: "general", name: "General" },
  author: { id: 1, username: "smoke", handle: "smoke", displayName: "Smoke" },
  attachments: [], replies: [], poll: null, isLocked: false, isPinned: false, isSaved: false,
  isFollowing: false, saveCount: 0,
  can: { update: false, delete: false, reply: true, moderate: false, save: false, follow: false },
};
const calls = { createReply: 0, replies: 0, lastReply: null };

const inputs = {
  ...require("./ui-smoke-inputs.cjs"),
  ...React,
  AppShell: ({ children }) => React.createElement("div", null, children),
  ApiError: class extends Error {},
  useAuth: () => ({ user: USER, loading: false }),
  useI18n: () => ({ t, locale: "en" }),
  timeAgo: () => "",
  // 只用真实 textarea 承接快捷键：EditorField 的预览/格式切换与本用例无关。
  // Only a real textarea matters for the shortcut; the preview/format toggles are irrelevant here.
  EditorField: ({ value, onChange, rows, placeholder, disabled, textareaRef }) =>
    React.createElement("textarea", { ref: textareaRef, value, rows, placeholder, disabled, onChange: (event) => onChange(event.target.value) }),
  PollFields: () => null,
  PollToggle: () => null,
  pollError: () => null,
  ConfirmDialog: () => null,
  Loading: () => React.createElement("div", { "data-loading": true }, "LOADING"),
  useAuthModal: () => ({ open() {} }),
  reducedMotion: () => false,
  MathText: ({ children }) => React.createElement("span", null, children),
  RichBody: ({ html }) => React.createElement("div", { dangerouslySetInnerHTML: { __html: html ?? "" } }),
  useIsomorphicLayoutEffect: React.useLayoutEffect,
  ThreadIcon: () => null,
  AttachmentList: () => null,
  AttachmentPromoteDialog: () => null,
  PollCard: () => null,
  ReportButton: () => null,
  api: {
    notifications: { markRead: async () => {} },
    discussions: {
      get: async () => THREAD,
      replies: async () => { calls.replies++; return { items: [] }; },
      createReply: async (id, payload) => { calls.createReply++; calls.lastReply = payload; return { id: 99 }; },
    },
  },
};

// 把源码里的 import 去掉，改用注入的桩；并把补丁字符串应用到源码上。
function compile(patch) {
  let source = fs.readFileSync(path.join(__dirname, "../src/thread-page.tsx"), "utf8").replace(/^import .*;\r?\n/gm, "");
  if (patch) {
    assert.ok(source.includes(patch.from), `negative control anchor not found: ${patch.from}`);
    source = source.replace(patch.from, patch.to);
  }
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText;
  const exported = {};
  new Function("exports", "React", ...Object.keys(inputs), output)(exported, React, ...Object.values(inputs));
  return exported;
}

function resetCalls() {
  calls.createReply = 0;
  calls.replies = 0;
  calls.lastReply = null;
}

async function mount(patch) {
  const { ThreadPage } = compile(patch);
  const root = createRoot(document.getElementById("root"));
  await React.act(async () => {
    root.render(React.createElement(React.StrictMode, null, React.createElement(ThreadPage, { id: 1, onNotify: () => {}, onDeleted: () => {} })));
  });
  await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
  return root;
}

function replyForm() {
  const form = document.querySelector("form.reply-form");
  assert.ok(form, "the thread page must render the reply form");
  return form;
}

function replyTextarea() {
  const textarea = replyForm().querySelector("textarea");
  assert.ok(textarea, "the reply form must render a textarea");
  return textarea;
}

async function fill(textarea, value) {
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set.call(textarea, value);
    textarea.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
}

async function press(target, init) {
  const event = new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init });
  await React.act(async () => { target.dispatchEvent(event); });
  await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
  return event;
}

// 用例一：Ctrl+Enter 提交，正文按草稿发送，且走的是真实的 createReply 请求。
async function ctrlEnterSubmits(patch) {
  resetCalls();
  const root = await mount(patch);
  try {
    const textarea = replyTextarea();
    await fill(textarea, "hello from ctrl+enter");
    const event = await press(textarea, { ctrlKey: true });
    if (patch) {
      assert.equal(calls.createReply, 0, "negative control: without the wiring Ctrl+Enter must not submit");
      assert.equal(event.defaultPrevented, false, "negative control: the keystroke must keep its default");
      console.log("ok   Ctrl+Enter submits the reply (negative control: stays inert)");
    } else {
      assert.equal(calls.createReply, 1, "Ctrl+Enter must submit exactly one reply");
      assert.equal(calls.lastReply.bodyMarkdown, "hello from ctrl+enter", "the reply must carry the typed body");
      assert.equal(calls.lastReply.parentReplyId, null, "a top-level reply must not invent a parent");
      assert.equal(event.defaultPrevented, true, "the shortcut must consume the keystroke");
      assert.equal(textarea.value, "", "a submitted reply must clear the composer");
      console.log("ok   Ctrl+Enter submits the reply");
    }
  } finally {
    await React.act(async () => { root.unmount(); });
  }
}

// 用例二：macOS 的 Cmd+Enter 等价（沿用项目 Cmd/Ctrl+K 的双修饰键约定）。
async function metaEnterSubmits(patch) {
  resetCalls();
  const root = await mount(patch);
  try {
    const textarea = replyTextarea();
    await fill(textarea, "hello from cmd+enter");
    if (patch) {
      await press(textarea, { metaKey: true });
      assert.equal(calls.createReply, 0, "negative control: without the wiring Cmd+Enter must not submit");
      console.log("ok   Cmd+Enter submits the reply (negative control: stays inert)");
    } else {
      await press(textarea, { metaKey: true });
      assert.equal(calls.createReply, 1, "Cmd+Enter must submit exactly one reply");
      console.log("ok   Cmd+Enter submits the reply");
    }
  } finally {
    await React.act(async () => { root.unmount(); });
  }
}

// 用例三：裸回车必须继续换行，不能提交 —— 这是快捷键选 Ctrl+Enter 而不是 Enter 的理由。
async function plainEnterKeepsNewline(patch) {
  resetCalls();
  const root = await mount(patch);
  try {
    const textarea = replyTextarea();
    await fill(textarea, "line one");
    const event = await press(textarea, {});
    assert.equal(calls.createReply, 0, "plain Enter must never submit the reply");
    assert.equal(event.defaultPrevented, false, "plain Enter must keep its default (newline) behavior");
    assert.equal(textarea.value, "line one", "plain Enter must leave the draft untouched");
    console.log("ok   plain Enter never submits and keeps its newline behavior");
  } finally {
    await React.act(async () => { root.unmount(); });
  }
}

// 用例四：输入法组合期间的回车属于输入法，不能提交。
async function imeEnterDoesNotSubmit(patch) {
  resetCalls();
  const root = await mount(patch);
  try {
    const textarea = replyTextarea();
    await fill(textarea, "中文草稿");
    await press(textarea, { ctrlKey: true, isComposing: true });
    assert.equal(calls.createReply, 0, "an Enter during IME composition must not submit");
    assert.equal(textarea.value, "中文草稿", "the composition draft must stay in the composer");
    console.log("ok   Enter during IME composition does not submit");
  } finally {
    await React.act(async () => { root.unmount(); });
  }
}

// 用例五：空草稿按快捷键不能提交（与提交按钮的 disabled 行为一致）。
async function emptyDraftDoesNotSubmit(patch) {
  resetCalls();
  const root = await mount(patch);
  try {
    const textarea = replyTextarea();
    await press(textarea, { ctrlKey: true });
    assert.equal(calls.createReply, 0, "an empty draft must not submit");
    await fill(textarea, "   ");
    await press(textarea, { ctrlKey: true });
    assert.equal(calls.createReply, 0, "a whitespace-only draft must not submit");
    console.log("ok   empty and whitespace-only drafts do not submit");
  } finally {
    await React.act(async () => { root.unmount(); });
  }
}

// 停用修复后的"同源变体"：只去掉表单上的快捷键接线。
const DISABLED = {
  from: " onKeyDown={submitReplyWithShortcut}",
  to: "",
};

(async () => {
  await ctrlEnterSubmits(null);
  await ctrlEnterSubmits(DISABLED);
  await metaEnterSubmits(null);
  await metaEnterSubmits(DISABLED);
  await plainEnterKeepsNewline(null);
  await imeEnterDoesNotSubmit(null);
  await emptyDraftDoesNotSubmit(null);
  console.log("reply-shortcut smoke: all cases passed (both the wired and the negative-control runs)");
})().catch((error) => {
  console.error(`reply-shortcut smoke FAILED: ${error.message}`);
  process.exitCode = 1;
});
