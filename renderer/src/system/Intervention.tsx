import React, { useEffect, useRef, useState, type FormEvent } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import type { FocusChallenge, FocusIntervention, SystemBridge } from '../bridge.ts'

export function InterventionPrompt({ value, bridge, onDismiss }: {
  value: FocusIntervention
  bridge: SystemBridge
  onDismiss: () => void
}) {
  const [challenge, setChallenge] = useState<FocusChallenge | null>(null)
  const [phrase, setPhrase] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [holding, setHolding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const holdTimer = useRef<number | null>(null)

  useEffect(() => () => {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current)
  }, [])

  const dismiss = async () => {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current)
    await bridge.dismissIntervention()
    onDismiss()
  }
  const begin = async () => {
    setBusy(true); setError(null)
    try { setChallenge(await bridge.beginFocusStop()) }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'The pass challenge is unavailable.') }
    finally { setBusy(false) }
  }
  const confirm = async () => {
    if (!challenge) return
    setBusy(true); setError(null)
    try {
      await bridge.requestPass(value.proc, challenge.token, phrase, reason)
      onDismiss()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The temporary pass was not granted.')
    } finally { setBusy(false) }
  }
  const submit = (event: FormEvent) => { event.preventDefault(); void confirm() }
  const cancelHold = () => {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current)
    holdTimer.current = null
    setHolding(false)
  }
  const beginHold = () => {
    if (!challenge || reason.trim().length < 4 || holding) return
    setHolding(true)
    holdTimer.current = window.setTimeout(() => {
      holdTimer.current = null
      setHolding(false)
      void confirm()
    }, value.holdSeconds * 1_000)
  }

  return (
    <div className="system-intervention-backdrop">
      <Card className="system-intervention p-6" role="dialog" aria-modal="true" aria-labelledby="intervention-title">
        <Badge variant="destructive">Focus block</Badge>
        <h2 id="intervention-title">Back to focus</h2>
        <p>Vigil closed <strong>{value.proc}</strong>{value.profile ? ` during ${value.profile}` : ''}.</p>
        {!challenge ? (
          <div className="system-actions">
            <Button disabled={busy} onClick={() => void begin()}>Use for 5 minutes</Button>
            <Button variant="secondary" onClick={() => void dismiss()}>Back to focus</Button>
          </div>
        ) : (
          <form className="system-form system-stop-flow" onSubmit={submit}>
            {value.mode === 'phrase' && (
              <Field>
                <FieldLabel htmlFor="intervention-phrase">Type <strong>{challenge.phrase}</strong></FieldLabel>
                <Input id="intervention-phrase" value={phrase} onChange={event => setPhrase(event.target.value)} autoComplete="off" required />
              </Field>
            )}
            <Field>
              <FieldLabel htmlFor="intervention-reason">Why do you need it?</FieldLabel>
              <Input id="intervention-reason" value={reason} onChange={event => setReason(event.target.value)} minLength={4} maxLength={300} required />
            </Field>
            <div className="system-actions">
              <Button variant="secondary" onClick={() => void dismiss()}>Back to focus</Button>
              {value.mode === 'hold' ? (
                <Button variant="destructive" data-holding={holding || undefined}
                  onPointerDown={beginHold} onPointerUp={cancelHold} onPointerLeave={cancelHold} onPointerCancel={cancelHold}>
                  {holding ? 'Keep holding…' : `Hold for ${value.holdSeconds}s`}
                </Button>
              ) : (
                <Button type="submit" disabled={busy}>Allow for 5 minutes</Button>
              )}
            </div>
          </form>
        )}
        {error && <Alert variant="destructive" role="status"><AlertDescription>{error}</AlertDescription></Alert>}
      </Card>
    </div>
  )
}

export function InterventionRecovery({ bridge }: { bridge: SystemBridge }) {
  const [value, setValue] = useState<FocusIntervention | null>(null)
  useEffect(() => bridge.onIntervention(setValue), [bridge])
  return value ? <InterventionPrompt value={value} bridge={bridge} onDismiss={() => setValue(null)} /> : null
}
