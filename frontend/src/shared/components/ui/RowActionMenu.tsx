import { MoreHorizontal } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cn } from '../../lib/cn'
import { Button } from './Button'

export interface RowActionMenuItem {
  label: string
  onSelect: () => void | Promise<void>
  disabled?: boolean
  danger?: boolean
}

interface RowActionMenuProps {
  items: RowActionMenuItem[]
  label?: string
}

const VIEWPORT_MARGIN = 8
const MENU_GAP = 6

export function RowActionMenu({ items, label = 'المزيد' }: RowActionMenuProps) {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const focusFirstItem = () => {
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus({ preventScroll: true })
  }

  const close = (restoreFocus = false) => {
    setOpen(false)
    setPosition(null)
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }))
  }

  useLayoutEffect(() => {
    if (!open) return
    const trigger = triggerRef.current
    const menu = menuRef.current
    if (!trigger || !menu) return
    const anchor = trigger.getBoundingClientRect()
    const width = Math.min(Math.max(menu.scrollWidth, 176), window.innerWidth - VIEWPORT_MARGIN * 2)
    const maxHeight = Math.max(96, window.innerHeight - VIEWPORT_MARGIN * 2)
    menu.style.width = `${width}px`
    menu.style.maxHeight = `${maxHeight}px`
    const height = Math.min(menu.getBoundingClientRect().height, maxHeight)
    const left = Math.min(Math.max(VIEWPORT_MARGIN, anchor.right - width), window.innerWidth - width - VIEWPORT_MARGIN)
    const fitsBelow = anchor.bottom + MENU_GAP + height <= window.innerHeight - VIEWPORT_MARGIN
    const top = fitsBelow
      ? Math.max(VIEWPORT_MARGIN, anchor.bottom + MENU_GAP)
      : Math.max(VIEWPORT_MARGIN, anchor.top - MENU_GAP - height)
    setPosition({ left, top, width, maxHeight })
  }, [open, items.length])

  useEffect(() => {
    if (!open || !position) return
    const menu = menuRef.current
    if (!menu) return
    const frame = window.requestAnimationFrame(focusFirstItem)
    return () => window.cancelAnimationFrame(frame)
  }, [open, position])

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target)) close()
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close(true)
        return
      }
      if (event.key === 'Tab') {
        event.preventDefault()
        close(true)
        return
      }
      const menu = menuRef.current
      if (!menu || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      const controls = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])'))
      if (!controls.length) return
      event.preventDefault()
      const current = controls.indexOf(document.activeElement as HTMLButtonElement)
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? controls.length - 1 : event.key === 'ArrowDown' ? (current + 1 + controls.length) % controls.length : (current - 1 + controls.length) % controls.length
      controls[next]?.focus()
    }
    let viewportListenersArmed = false
    let secondFrame = 0
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => { viewportListenersArmed = true })
    })
    const closeForViewportChange = () => {
      if (viewportListenersArmed) close()
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    window.addEventListener('resize', closeForViewportChange)
    window.addEventListener('scroll', closeForViewportChange, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
      window.cancelAnimationFrame(firstFrame)
      window.cancelAnimationFrame(secondFrame)
      window.removeEventListener('resize', closeForViewportChange)
      window.removeEventListener('scroll', closeForViewportChange, true)
    }
  }, [open])

  return <>
    <Button
      ref={triggerRef}
      size="icon"
      variant="ghost"
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      icon={<MoreHorizontal className="size-4" />}
      onClick={() => setOpen((value) => { if (!value) setPosition(null); return !value })}
      onKeyDown={(event) => {
        if (!open || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        focusFirstItem()
      }}
    />
    {open && typeof document !== 'undefined' && createPortal(
      <div ref={menuRef} role="menu" aria-label={label} data-row-action-menu className="scrollbar-subtle fixed z-[120] overflow-y-auto rounded-xl border border-black/[0.07] bg-cream-50 p-1.5 shadow-float" style={position ? { left: position.left, top: position.top, width: position.width, maxHeight: position.maxHeight } : { visibility: 'hidden' }}>
        {items.map((item) => <button key={item.label} type="button" role="menuitem" disabled={item.disabled} className={cn('focus-ring block min-h-10 w-full rounded-lg px-3 py-2 text-right text-sm font-semibold hover:bg-black/[0.04] disabled:opacity-50', item.danger && 'text-danger hover:bg-danger/[0.06]')} onClick={() => { close(); void item.onSelect() }}>{item.label}</button>)}
      </div>, document.body,
    )}
  </>
}
