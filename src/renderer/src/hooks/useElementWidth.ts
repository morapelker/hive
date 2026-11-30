import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * The width of an element, kept current with a ResizeObserver. Layouts that depend on the
 * space they are given (not the window) use this to switch between one and two columns.
 * Returns 0 until the first measurement, so callers should treat 0 as "wide".
 */
export function useElementWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null)
  const [width, setWidth] = useState(0)

  const measure = useCallback(() => {
    if (ref.current) setWidth(Math.round(ref.current.getBoundingClientRect().width))
  }, [])

  useEffect(() => {
    measure()
    if (!ref.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [measure])

  return [ref, width]
}
