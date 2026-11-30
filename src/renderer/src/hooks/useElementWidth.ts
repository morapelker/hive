import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * The width of an element, kept current with a ResizeObserver. Layouts that depend on the
 * space they are given (not the window) use this to switch between one and two columns.
 * Returns 0 until the first measurement, so callers should treat 0 as "wide".
 *
 * Returns a callback ref: the element may mount later than the component (after data loads),
 * and the observer must start whenever it does.
 */
export function useElementWidth<T extends HTMLElement>(): [(element: T | null) => void, number] {
  const [width, setWidth] = useState(0)
  const observer = useRef<ResizeObserver | null>(null)

  const ref = useCallback((element: T | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!element) return
    const measure = (): void => setWidth(Math.round(element.getBoundingClientRect().width))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    observer.current = new ResizeObserver(measure)
    observer.current.observe(element)
  }, [])

  useEffect(() => () => observer.current?.disconnect(), [])

  return [ref, width]
}
