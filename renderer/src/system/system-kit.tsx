/**
 * Loading, errors and action buttons shared by Settings and Focus: one bounded loader per
 * card (no overlapping requests, nothing while the tab is hidden) and one way to show a failure.
 */
import React, { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, LoaderCircle } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader } from '@/components/ui/empty'

interface LoadState<T> {
  value: T | null
  error: string | null
  loading: boolean
}

export function message(error: unknown): string {
  return error instanceof Error ? error.message : 'The local service did not respond.'
}

export function useResource<T>(loader: () => Promise<T>, pollMs = 0) {
  const [state, setState] = useState<LoadState<T>>({ value: null, error: null, loading: true })
  const inFlight = useRef(false)
  const mounted = useRef(true)
  const refresh = useCallback(async () => {
    if (inFlight.current || document.hidden) return
    inFlight.current = true
    try {
      const value = await loader()
      if (mounted.current) setState({ value, error: null, loading: false })
    } catch (error) {
      if (mounted.current) setState(current => ({ ...current, error: message(error), loading: false }))
    } finally {
      inFlight.current = false
    }
  }, [loader])
  useEffect(() => {
    mounted.current = true
    void refresh()
    let timer: ReturnType<typeof setInterval> | undefined
    const visibility = () => {
      clearInterval(timer)
      if (!document.hidden) {
        void refresh()
        if (pollMs > 0) timer = setInterval(() => void refresh(), pollMs)
      }
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    return () => {
      mounted.current = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [pollMs, refresh])
  return { ...state, refresh }
}

export type Resource<T> = ReturnType<typeof useResource<T>>

export function InlineError({ children }: { children: ReactNode }) {
  return <Alert variant="destructive" role="status" className="system-note"><AlertDescription>{children}</AlertDescription></Alert>
}

export function LoadBoundary<T>({ state, children }: { state: Resource<T>; children(value: T): ReactNode }) {
  if (state.loading && state.value === null) {
    return <Empty className="system-empty"><EmptyHeader><LoaderCircle className="system-spin" /><EmptyDescription>Loading local state…</EmptyDescription></EmptyHeader></Empty>
  }
  if (state.error && state.value === null) {
    return <Empty className="system-empty is-error"><EmptyHeader><AlertTriangle /><EmptyDescription>{state.error}</EmptyDescription></EmptyHeader><EmptyContent><Button variant="secondary" size="sm" onClick={() => void state.refresh()}>Try again</Button></EmptyContent></Empty>
  }
  return <>{state.error && <InlineError>Update failed: {state.error}</InlineError>}{state.value && children(state.value)}</>
}

type ActionVariant = 'primary' | 'danger'
const ACTION_VARIANT = { primary: 'default', danger: 'destructive' } as const

export function ActionButton({ busy, tone, children, ...props }: React.ComponentProps<typeof Button> & { busy?: boolean; tone?: ActionVariant }) {
  return <Button variant={tone ? ACTION_VARIANT[tone] : 'secondary'} {...props} disabled={busy || props.disabled}>{busy ? <LoaderCircle className="system-spin" /> : null}{children}</Button>
}
