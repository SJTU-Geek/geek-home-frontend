import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import './Combobox.css';

export interface ComboboxOption<V extends string> {
  value: V;
  label: string;
  /** 显示在右侧的补充信息，如数量 */
  badge?: string;
}

interface ComboboxProps<V extends string> {
  /** 无障碍名称，如「分类筛选」 */
  label: string;
  /** 显示在选中值前面的字段名，如「分类」 */
  prefix?: string;
  options: ComboboxOption<V>[];
  value: V;
  onChange: (value: V) => void;
  disabled?: boolean;
}

/**
 * 下拉单选（combobox）。选项可能有很多个、放不下一排筛选按钮时用它。
 *
 * 键盘：↑ ↓ 移动高亮，Home / End 跳到首尾，Enter 选中，Esc 收起并把焦点还给按钮。
 * 焦点始终停在列表本身，高亮项靠 aria-activedescendant 指过去（ARIA listbox 的标准做法）。
 */
export default function Combobox<V extends string>({
  label,
  prefix,
  options,
  value,
  onChange,
  disabled,
}: ComboboxProps<V>) {
  const id = useId();
  const listId = `${id}-listbox`;
  const optionId = (index: number) => `${id}-option-${index}`;

  const [open, setOpen] = useState(false);
  // 键盘高亮的下标，只在展开时有意义
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const selectedIndex = Math.max(
    options.findIndex((o) => o.value === value),
    0,
  );
  // 展开时按钮上跟着显示高亮项，和原生下拉框的手感一致
  const shownIndex = open ? activeIndex : selectedIndex;

  const close = (focusTrigger: boolean) => {
    setOpen(false);
    if (focusTrigger) triggerRef.current?.focus();
  };

  const choose = (index: number) => {
    const option = options[index];
    if (option) onChange(option.value);
    close(true);
  };

  const setActive = (index: number) => {
    setActiveIndex(index);
    // 把高亮项滚进列表的可视区域。不用 scrollIntoView，免得连页面一起滚
    const list = listRef.current;
    const item = document.getElementById(optionId(index));
    if (!list || !item) return;
    const top = item.offsetTop - list.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  };

  useEffect(() => {
    // 打开后焦点进入列表，↑ ↓ 才能直接移动高亮
    if (open) listRef.current?.focus();
  }, [open]);

  useEffect(() => {
    // 点到组件外面时收起（不抢焦点）
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const onListKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const last = options.length - 1;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setActive(Math.min(activeIndex + 1, last));
        break;
      case 'ArrowUp':
        e.preventDefault();
        setActive(Math.max(activeIndex - 1, 0));
        break;
      case 'Home':
        e.preventDefault();
        setActive(0);
        break;
      case 'End':
        e.preventDefault();
        setActive(last);
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        choose(activeIndex);
        break;
      case 'Escape':
        e.preventDefault();
        close(true);
        break;
      case 'Tab':
        close(false); // 让焦点正常移到下一个控件
        break;
    }
  };

  const shown = options[shownIndex];

  return (
    <div
      className="combobox"
      ref={rootRef}
      onBlur={(e) => {
        // Tab 离开整个组件时收起
        if (!e.currentTarget.contains(e.relatedTarget)) close(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`combobox__trigger${open ? ' is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => {
          if (open) {
            close(true);
          } else {
            setActiveIndex(selectedIndex);
            setOpen(true);
          }
        }}
        onKeyDown={(e) => {
          // 收起时按 ↑ ↓ 直接展开，和原生下拉框一致
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            setActiveIndex(selectedIndex);
            setOpen(true);
          }
        }}
      >
        {prefix && <span className="combobox__prefix">{prefix}</span>}
        <span className="combobox__value">{shown?.label}</span>
        {shown?.badge && <span className="combobox__badge">{shown.badge}</span>}
        <svg className="combobox__arrow" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden>
          <path d="M2.5 4.5L6 8L9.5 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />
        </svg>
      </button>

      {open && (
        <ul
          className="combobox__list"
          id={listId}
          role="listbox"
          aria-label={label}
          aria-activedescendant={optionId(activeIndex)}
          tabIndex={0}
          ref={listRef}
          onKeyDown={onListKeyDown}
        >
          {options.map((o, i) => (
            <li
              key={o.value}
              id={optionId(i)}
              role="option"
              aria-selected={o.value === value}
              className={`combobox__option${i === activeIndex ? ' is-active' : ''}${
                o.value === value ? ' is-selected' : ''
              }`}
              // 按下时不让选项抢走列表的焦点，点击才选中
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => {
                if (activeIndex !== i) setActiveIndex(i);
              }}
              onClick={() => choose(i)}
            >
              <span className="combobox__option-label">{o.label}</span>
              {o.badge && <span className="combobox__option-badge">{o.badge}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
