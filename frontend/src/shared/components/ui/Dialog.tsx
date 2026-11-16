import { X } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useEffect, useId, useRef, type ReactNode } from 'react'
import { cn } from '../../lib/cn'
import { Button } from './Button'

type DialogSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl'
type DialogPlacement = 'center' | 'end'

interface DialogProps {
  open?: boolean
  title: string
  description?: ReactNode
  children: ReactNode
  footer?: ReactNode
  onClose: () => void | Promise<void>
  size?: DialogSize
  closeOnBackdrop?: boolean
  closeOnEscape?: boolean
  busy?: boolean
  bodyClassName?: string
  panelClassName?: string
  placement?: DialogPlacement
}

const sizes: Record<DialogSize, string> = {
  sm: 'max-w-md',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
  '2xl': 'max-w-5xl',
}

const focusableSelector = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

let openDialogs = 0
let previousBodyOverflow = ''
let previousBodyPaddingInlineEnd = ''
const dialogStack: symbol[] = []

function lockDocumentScroll() {
  if (openDialogs === 0) {
    previousBodyOverflow = document.body.style.overflow
    previousBodyPaddingInlineEnd = document.body.style.paddingInlineEnd
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth
    document.body.style.overflow = 'hidden'
    if (scrollbarWidth > 0) document.body.style.paddingInlineEnd = `${scrollbarWidth}px`
  }
  openDialogs += 1
  return () => {
    openDialogs = Math.max(0, openDialogs - 1)
    if (openDialogs === 0) {
      document.body.style.overflow = previousBodyOverflow
      document.body.style.paddingInlineEnd = previousBodyPaddingInlineEnd
    }
  }
}

export function Dialog({
  open = true,
  title,
  description,
  children,
  footer,
  onClose,
  size = 'md',
  closeOnBackdrop = true,
  closeOnEscape = true,
  busy = false,
  bodyClassName,
  panelClassName,
  placement = 'center',
}: DialogProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null,
  )
  const titleId = useId()
  const descriptionId = useId()
  const instance = useRef(Symbol('dialog'))
  const closeRef = useRef(onClose)
  const busyRef = useRef(busy)
  const escapeRef = useRef(closeOnEscape)
  const closingRef = useRef(false)
  closeRef.current = onClose
  busyRef.current = busy
  escapeRef.current = closeOnEscape

  const requestClose = async () => {
    if (busyRef.current || closingRef.current) return
    closingRef.current = true
    try {
      await closeRef.current()
    } finally {
      closingRef.current = false
    }
  }
  const requestCloseRef = useRef(requestClose)
  requestCloseRef.current = requestClose

  useEffect(() => {
    if (!open) return
    const activeBeforeOpen = restoreFocusRef.current
    const dialogInstance = instance.current
    const unlock = lockDocumentScroll()
    dialogStack.push(dialogInstance)

    const focusFirstControl = () => {
      const panel = panelRef.current
      if (!panel) return
      const first = panel.querySelector<HTMLElement>('[data-autofocus]') ?? panel.querySelector<HTMLElement>(focusableSelector)
      ;(first ?? panel).focus({ preventScroll: true })
    }
    const frame = window.requestAnimationFrame(focusFirstControl)

    const handleKeyDown = (event: KeyboardEvent) => {
      if (dialogStack[dialogStack.length - 1] !== dialogInstance) return
      if (document.activeElement instanceof HTMLElement && document.activeElement.closest('[data-row-action-menu]')) return
      if (event.key === 'Escape' && escapeRef.current && !busyRef.current) {
        event.preventDefault()
        void requestCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const panel = panelRef.current
      if (!panel) return
      const controls = Array.from(panel.querySelectorAll<HTMLElement>(focusableSelector))
        .filter((control) => control.getClientRects().length > 0 && control.getAttribute('aria-hidden') !== 'true')
      if (!controls.length) {
        event.preventDefault()
        panel.focus()
        return
      }
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('keydown', handleKeyDown)
      const stackIndex = dialogStack.lastIndexOf(dialogInstance)
      if (stackIndex >= 0) dialogStack.splice(stackIndex, 1)
      unlock()
      if (activeBeforeOpen?.isConnected) activeBeforeOpen.focus({ preventScroll: true })
    }
  }, [open])

  if (!open || typeof document === 'undefined') return null

  return createPortal(
    <div
      data-dialog-overlay
      className={cn(
        'fixed inset-0 z-[100] min-h-0 overflow-hidden bg-ink-950/50 p-0 backdrop-blur-[2px]',
        placement === 'center' ? 'grid place-items-center sm:p-4' : 'flex justify-end',
      )}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && closeOnBackdrop) void requestClose()
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={cn(
          'flex max-h-[100dvh] min-h-0 w-full flex-col overflow-hidden bg-cream-50 text-ink-950 shadow-2xl outline-none sm:max-h-[calc(100dvh-2rem)] sm:rounded-2xl',
          placement === 'end' && 'h-[100dvh] max-h-[100dvh] sm:max-h-[100dvh] sm:rounded-none',
          sizes[size],
          panelClassName,
        )}
      >
        <header data-dialog-header className="flex shrink-0 items-start justify-between gap-4 border-b border-black/[0.07] px-4 py-4 sm:px-5">
          <div className="min-w-0">
            <h2 id={titleId} className="break-words text-lg font-bold sm:text-xl">{title}</h2>
            {description && <div id={descriptionId} className="mt-1 text-sm leading-6 text-ink-500">{description}</div>}
          </div>
          <Button size="icon" variant="ghost" aria-label="إغلاق" disabled={busy} icon={<X className="size-5" />} onClick={() => void requestClose()} />
        </header>
        <div data-dialog-body className={cn('scrollbar-subtle min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5', bodyClassName)}>
          {children}
        </div>
        {footer && <footer data-dialog-footer className="shrink-0 border-t border-black/[0.07] bg-cream-50 px-4 py-3 sm:px-5 sm:py-4">{footer}</footer>}
      </div>
    </div>,
    document.body,
  )
}

export function DialogActions({ children }: { children: ReactNode }) {
  return <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">{children}</div>
}
