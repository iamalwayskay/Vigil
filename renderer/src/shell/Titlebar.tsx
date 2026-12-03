import { PomodoroPill } from '../board/pomodoro/PomodoroPill'
import { Maximize2, Minimize2, Minus, Moon, Sun, X, type LucideIcon } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { ShellBridge, TrackingHealth } from '../bridge.ts'

export type Theme = 'light' | 'dark'

const STATUS: Record<TrackingHealth | 'checking', string> = {
  checking: 'Checking tracker',
  connected: 'Tracker connected',
  unavailable: 'Offline',
}

function WindowControl({ icon: Icon, 'aria-label': label, hint, onClick, danger = false }: {
  icon: LucideIcon
  'aria-label': string
  hint: string
  onClick: () => void
  danger?: boolean
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          className={cn('vigil-titlebar__control h-full w-12 rounded-none px-0 text-muted-foreground hover:text-foreground',
            danger && 'hover:bg-destructive hover:text-destructive-foreground')}
          onClick={onClick}
          aria-label={label}
        >
          <Icon className="size-4" strokeWidth={1.5} aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{hint}</TooltipContent>
    </Tooltip>
  )
}

/**
 * The top dock: one 56 px bar. Vigil mark and the live tracker dot on the left, the four
 * spaces in the centre (passed in as `children`), the theme switch on the right.
 */
export function Titlebar({ shell, theme, onTheme, sample = false, children }: {
  shell: ShellBridge
  children?: ReactNode
  sample?: boolean
  theme: Theme
  onTheme: (theme: Theme) => void
}) {
  const [health, setHealth] = useState<TrackingHealth | 'checking'>('checking')
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    let alive = true
    // A hidden tab asks nothing, so the server can go idle and exit.
    const refresh = () => document.hidden ? undefined : void shell.trackingHealth()
      .then(value => { if (alive) setHealth(value) })
      .catch(() => { if (alive) setHealth('unavailable') })
    refresh()
    const timer = window.setInterval(refresh, 30_000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [shell])

  const toggleMaximize = async () => setMaximized(await shell.toggleMaximizeWindow())
  return (
    <header className="vigil-titlebar" onDoubleClick={shell.windowControls ? () => void toggleMaximize() : undefined}>
      <div className="vigil-titlebar__brand">
        <img src={new URL('../../../assets/icon.png', import.meta.url).href} alt="" />
        <span className="vigil-titlebar__name">Vigil</span>
        <span className={`vigil-titlebar__status is-${health}`} role="status" title={STATUS[health]}>
          <span className="vigil-titlebar__dot" aria-hidden="true" />
          <span className="vigil-titlebar__status-text">{sample ? 'Sample data' : STATUS[health]}</span>
        </span>
      </div>
      {children}
      <div className="vigil-titlebar__controls" onDoubleClick={event => event.stopPropagation()}>
        <PomodoroPill />
        <WindowControl
          icon={theme === 'dark' ? Sun : Moon}
          aria-label={theme === 'dark' ? 'Use light theme' : 'Use dark theme'}
          hint={theme === 'dark' ? 'Light theme' : 'Dark theme'}
          onClick={() => onTheme(theme === 'dark' ? 'light' : 'dark')}
        />
        {shell.windowControls && <>
          <WindowControl icon={Minus} aria-label="Minimize window" hint="Minimize" onClick={() => void shell.minimizeWindow()} />
          <WindowControl icon={maximized ? Minimize2 : Maximize2} aria-label="Maximize window" hint={maximized ? 'Restore' : 'Maximize'} onClick={() => void toggleMaximize()} />
          <WindowControl icon={X} aria-label="Close window" hint="Close to tray" onClick={() => void shell.closeWindow()} danger />
        </>}
      </div>
    </header>
  )
}
