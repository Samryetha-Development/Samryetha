import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";

import { cx } from "./cx.js";

export type DropdownProps<T> = {
  items: T[];
  value: T | null;
  onChange: (item: T) => void;
  getKey: (item: T) => string | number;
  getLabel: (item: T) => ReactNode;
  /**
   * 必填：组件不依赖宿主的 i18n，由调用方传入已翻译好的文案。
   * （早先这里读 useI18n()，是把组件库和宿主绑死的那一处。）
   */
  placeholder: ReactNode;
  ariaLabel: string;
  label?: ReactNode;
  className?: string;
  disabled?: boolean;
  getDisabled?: (item: T) => boolean;
};

/**
 * 泛型 listbox。刻意**不** portal：它是 z-index 50 的定位元素，
 * portal 化会丢掉「在 dialog 内部仍压在遮罩之上」这个行为。
 *
 * 关闭语义手写：不要换回 Radix DismissableLayer。Dialog 内容里的
 * DismissableLayer 会按层级给子层写 inline `pointer-events: none`（Dropdown
 * 的层登记得比 Dialog 内容早，被判成下层），于是弹窗内的下拉用鼠标点不到
 * 触发器（浏览器里表现为完全不响应）。这里自己监听：
 *   - pointerdown 捕获阶段：target 不在 picker 内就关；
 *   - Esc 挂在 window 捕获阶段并 stopPropagation：window 早于 Dialog 的
 *     document 监听，保证只关菜单、不把整个弹窗一起关掉。
 */
export function Dropdown<T>({ items, value, onChange, getKey, getLabel, placeholder, ariaLabel, label, className, disabled = false, getDisabled }: DropdownProps<T>) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const listboxId = `s-dropdown-${useId().replace(/:/g, "")}`;

  const selectableItems = items.filter((item) => !getDisabled?.(item));
  const move = (direction: -1 | 1) => {
    if (disabled || selectableItems.length === 0) return;
    const current = value ? selectableItems.findIndex((item) => String(getKey(item)) === String(getKey(value))) : -1;
    const nextIndex = (current + direction + selectableItems.length) % selectableItems.length;
    onChange(selectableItems[nextIndex]);
    setOpen(true);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
    }
  };

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && pickerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleEscape, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleEscape, true);
    };
  }, [open]);

  const selectedKey = value == null ? null : String(getKey(value));
  const picker = (
    <div className={cx("form-field", "compact-field", "board-picker", className)} ref={pickerRef}>
      {label ? <span className="dropdown-label">{label}</span> : <span className="sr-only">{ariaLabel}</span>}
      <button
        className={cx("board-select", open && "open")}
        type="button"
        ref={triggerRef}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={handleKeyDown}
      >
        <span>{value == null ? placeholder : getLabel(value)}</span>
        <span className="board-chevron" aria-hidden="true" />
      </button>
      <div className={cx("board-options", open && "open")} id={listboxId} role="listbox" aria-label={ariaLabel} aria-hidden={!open}>
        {items.map((item) => {
          const itemKey = String(getKey(item));
          const selected = selectedKey === itemKey;
          const itemDisabled = getDisabled?.(item) ?? false;
          return (
            <button
              className={cx("board-option", selected && "selected")}
              key={itemKey}
              type="button"
              role="option"
              tabIndex={open && !itemDisabled ? 0 : -1}
              disabled={itemDisabled}
              aria-selected={selected}
              aria-disabled={itemDisabled || undefined}
              onClick={() => {
                if (itemDisabled) return;
                onChange(item);
                setOpen(false);
              }}
            >
              <span>{getLabel(item)}</span>
              {selected && <span className="board-option-mark" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    </div>
  );

  return picker;
}
