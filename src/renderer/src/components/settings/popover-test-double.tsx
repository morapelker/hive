// For tests only: `@/components/ui/popover` drawn in place. Opening a Radix popover blocks jsdom
// for five seconds and more each time (its positioning never settles there), as its menus do.
// This stand-in keeps what the tests of a popover's contents rely on: closed until its trigger
// is clicked, the contents mounted only while it is open, `open` and `onOpenChange` honoured.
// It has no portal, no placement, no focus handling and no closing on Escape or on a click
// outside. That the real one opens under its button is checked by no test: a file that mocks the popover draws every popover of the
// component under test with this stand-in.
//
//   vi.mock('@/components/ui/popover', () => import('./popover-test-double'))
import {
  cloneElement,
  createContext,
  useContext,
  useState,
  type MouseEvent,
  type ReactElement,
  type ReactNode
} from 'react'

interface PopoverState {
  readonly open: boolean
  readonly setOpen: (open: boolean) => void
}

const PopoverContext = createContext<PopoverState>({ open: false, setOpen: () => undefined })

export function Popover({
  open,
  onOpenChange,
  children
}: {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children?: ReactNode
}): React.JSX.Element {
  const [uncontrolled, setUncontrolled] = useState(false)
  const setOpen = (next: boolean): void => {
    setUncontrolled(next)
    onOpenChange?.(next)
  }
  return (
    <PopoverContext.Provider value={{ open: open ?? uncontrolled, setOpen }}>
      {children}
    </PopoverContext.Provider>
  )
}

/**
 * As the real trigger with `asChild`: the child is the button, clicking it opens or closes. The
 * child's own `onClick` runs first and, as with the real one, keeps the popover as it is when
 * it prevents the default.
 */
export function PopoverTrigger({
  children
}: {
  asChild?: boolean
  children: ReactElement<{ onClick?: (event: MouseEvent) => void; 'aria-expanded'?: boolean }>
}): React.JSX.Element {
  const { open, setOpen } = useContext(PopoverContext)
  const own = children.props.onClick
  return cloneElement(children, {
    onClick: (event: MouseEvent) => {
      own?.(event)
      if (!event.defaultPrevented) setOpen(!open)
    },
    'aria-expanded': open
  })
}

/** As the real anchor with `asChild`: the child itself. Drawn in place, nothing is anchored. */
export function PopoverAnchor({
  children
}: {
  asChild?: boolean
  children?: ReactNode
}): React.JSX.Element {
  return <>{children}</>
}

export function PopoverContent({ children }: { children?: ReactNode }): React.JSX.Element | null {
  const { open } = useContext(PopoverContext)
  return open ? <div data-slot="popover-content">{children}</div> : null
}
