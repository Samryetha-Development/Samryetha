// Exercise the hand-rolled dismissal behavior of the shared Dropdown listbox,
// including inside a modal dialog where Radix DismissableLayer would otherwise
// write inline pointer-events: none onto the picker and kill mouse input.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { JSDOM } = require("jsdom");

const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost/feedback" });
global.window = dom.window;
global.document = dom.window.document;
for (const name of [
  "Event", "CustomEvent", "KeyboardEvent", "MouseEvent", "FocusEvent", "Node", "Element", "HTMLElement",
  "MutationObserver", "DOMRect", "NodeFilter", "Range", "Selection", "DocumentFragment", "ShadowRoot",
  "HTMLInputElement", "HTMLTextAreaElement", "HTMLSelectElement", "HTMLButtonElement", "HTMLAnchorElement",
  "HTMLIFrameElement", "HTMLDivElement", "HTMLSpanElement", "HTMLFormElement", "SVGElement",
]) {
  if (dom.window[name]) global[name] = dom.window[name];
}
global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
Object.defineProperty(global, "navigator", { configurable: true, value: dom.window.navigator });
global.IS_REACT_ACT_ENVIRONMENT = true;
global.requestAnimationFrame = (callback) => setTimeout(callback, 0);
global.cancelAnimationFrame = clearTimeout;
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
global.ResizeObserver = ResizeObserverStub;
dom.window.ResizeObserver = ResizeObserverStub;
dom.window.matchMedia = dom.window.matchMedia ?? (() => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
}));

const React = require("react");
const { createRoot } = require("react-dom/client");
const { act } = React;
const Dialog = require("@radix-ui/react-dialog");

const source = fs.readFileSync(path.join(__dirname, "../src/ui-commons/dropdown.tsx"), "utf8");
const input = {
  ...React,
  cx: (...parts) => parts.filter(Boolean).join(" "),
};

function compile(patch) {
  let code = source;
  if (patch) {
    assert.ok(code.includes(patch.match), `negative control anchor missing for ${patch.name}`);
    code = code.replace(patch.match, patch.replace);
  }
  code = code.replace(/^import .*;\r?\n/gm, "");
  const output = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React },
  }).outputText;
  const exported = {};
  new Function("exports", "React", ...Object.keys(input), output)(exported, React, ...Object.values(input));
  return exported.Dropdown;
}

const items = ["suggestion", "bug"];
const labels = { suggestion: "Suggestion", bug: "Bug" };
let changed = [];
let dialogClosed = 0;

function renderDialog(Dropdown) {
  return React.createElement(
    Dialog.Root,
    { open: true, onOpenChange: (open) => { if (!open) dialogClosed++; } },
    React.createElement(
      Dialog.Portal,
      null,
      React.createElement(Dialog.Overlay, { className: "dialog-overlay" }),
      React.createElement(
        Dialog.Content,
        { className: "dialog-content feedback-modal" },
        React.createElement(Dialog.Title, null, "Feedback"),
        React.createElement(Dropdown, {
          items,
          value: "suggestion",
          onChange: (item) => changed.push(item),
          getKey: (item) => item,
          getLabel: (item) => labels[item],
          placeholder: "Choose",
          ariaLabel: "Feedback type",
          label: "Type",
        }),
      ),
    ),
  );
}

const trigger = () => document.querySelector(".board-select");
const menu = () => document.querySelector(".board-options");
const modal = () => document.querySelector(".feedback-modal");

async function mount(Dropdown) {
  const root = createRoot(document.getElementById("root"));
  changed = [];
  dialogClosed = 0;
  await act(async () => { root.render(renderDialog(Dropdown)); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
  return root;
}

async function unmount(root) {
  await act(async () => { root.unmount(); });
}

async function click(element) {
  assert.ok(element);
  await act(async () => { element.click(); });
}

async function dispatch(target, event) {
  await act(async () => { target.dispatchEvent(event); });
}

function pointerDown() {
  return new dom.window.Event("pointerdown", { bubbles: true, cancelable: true });
}

function escape() {
  return new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
}

(async () => {
  const Dropdown = compile();

  // 1. Inside a modal dialog the picker must stay mouse-interactive: no inline
  //    pointer-events: none from a nested DismissableLayer, body still blocked.
  let root = await mount(Dropdown);
  const picker = document.querySelector(".board-picker");
  assert.equal(picker.style.pointerEvents, "", "dialog must not inject inline pointer-events on the picker");
  assert.equal(dom.window.getComputedStyle(picker).pointerEvents, "auto");
  assert.equal(document.body.style.pointerEvents, "none", "modal dialog should disable body pointer events");

  // 2. Click open, option click selects and closes.
  await click(trigger());
  assert.equal(trigger().getAttribute("aria-expanded"), "true");
  assert.ok(menu().classList.contains("open"));
  const options = [...document.querySelectorAll(".board-option")];
  assert.deepEqual(options.map((option) => option.textContent), ["Suggestion", "Bug"]);
  await click(options[1]);
  assert.deepEqual(changed, ["bug"]);
  assert.equal(trigger().getAttribute("aria-expanded"), "false", "选择后菜单应关闭");
  assert.equal(dialogClosed, 0, "选择选项不应关闭弹窗");

  // 3. Escape closes only the menu (dialog survives), restores focus, and is
  //    swallowed before Radix Dialog's document-level escape handler.
  await click(trigger());
  const menuEscape = escape();
  await dispatch(document, menuEscape);
  assert.equal(menuEscape.defaultPrevented, true, "菜单内的 Esc 应被拦截");
  assert.equal(trigger().getAttribute("aria-expanded"), "false", "Esc 应只关闭菜单");
  assert.ok(modal(), "Esc 不应关闭弹窗");
  assert.equal(dialogClosed, 0, "Esc 不应触发弹窗关闭");
  assert.equal(document.activeElement, trigger(), "Esc 后焦点应回到触发器");
  assert.equal(changed.length, 1, "Esc 不应改变选中值");

  // 4. The next Escape (menu already closed) still closes the dialog natively.
  await dispatch(document, escape());
  assert.equal(dialogClosed, 1, "菜单关闭后 Esc 应继续交给 Dialog 处理");

  // 5. Pointerdown outside the picker closes the menu; inside keeps it open.
  await click(trigger());
  await dispatch(document.body, pointerDown());
  assert.equal(trigger().getAttribute("aria-expanded"), "false", "点击外部应关闭菜单");
  await click(trigger());
  await dispatch(trigger(), pointerDown());
  assert.equal(trigger().getAttribute("aria-expanded"), "true", "点击触发器自身不应提前关闭菜单");
  await click(trigger());
  await unmount(root);

  // 6. Negative control: drop the pointerdown listener -> outside click no
  //    longer closes the menu, proving the outside-click assertion is real.
  const noPointerDown = compile({
    name: "remove pointerdown listener",
    match: '    document.addEventListener("pointerdown", handlePointerDown, true);\n',
    replace: "",
  });
  root = await mount(noPointerDown);
  await click(trigger());
  await dispatch(document.body, pointerDown());
  assert.equal(trigger().getAttribute("aria-expanded"), "true", "负向对照：没有 pointerdown 监听时外部点击不应关闭菜单");
  await unmount(root);

  // 7. Negative control: drop the keydown listener -> Escape no longer closes
  //    the menu and falls through to the dialog, proving the stopPropagation
  //    assertion above is real.
  const noEscape = compile({
    name: "remove escape listener",
    match: '    window.addEventListener("keydown", handleEscape, true);\n',
    replace: "",
  });
  root = await mount(noEscape);
  await click(trigger());
  const leakedEscape = escape();
  await dispatch(document, leakedEscape);
  assert.equal(trigger().getAttribute("aria-expanded"), "true", "负向对照：没有 keydown 监听时 Esc 不应关闭菜单");
  assert.equal(dialogClosed, 1, "负向对照：Esc 应穿透到 Dialog 并关闭弹窗");
  await unmount(root);

  console.log("dropdown dismissal smoke passed (7 cases, 2 negative controls)");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
