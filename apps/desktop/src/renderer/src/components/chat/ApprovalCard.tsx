import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, FileText, Loader2, ShieldAlert } from 'lucide-react'
import type { ApprovalDecision, ApprovalScope, ToolRisk } from '@rig/shared'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { PendingApproval } from '@/lib/types'

const riskBadge: Record<ToolRisk, string> = {
  read: 'border-border/70 text-muted-foreground',
  write: 'border-warn/30 bg-warn/10 text-warn',
  destructive: 'border-destructive/30 bg-destructive/10 text-destructive',
}

const riskLabel: Record<ToolRisk, string> = {
  read: 'read',
  write: 'write',
  destructive: 'destructive',
}

function Countdown({ expiresAt }: { expiresAt: number }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  return (
    <span className="font-mono text-[10px] text-muted-2">
      {seconds > 0 ? `${seconds}s left` : 'expired'}
    </span>
  )
}

function Preview({
  preview,
}: {
  preview: NonNullable<PendingApproval['request']['preview']>
}) {
  const body = preview.kind === 'diff' ? preview.patch : preview.body
  const lines = useMemo(() => body.split('\n'), [body])
  const long = lines.length > 20

  return (
    <div className="mt-2 overflow-hidden rounded-md border border-border/60 bg-secondary/30">
      <div className="flex items-center gap-2 border-b border-border/50 px-2.5 py-1.5 text-[11px] text-muted-foreground">
        <FileText className="size-3 shrink-0" />
        <span className="truncate">{preview.title}</span>
        {preview.kind === 'diff' ? (
          <span className="ml-auto shrink-0 font-mono text-[10px]">diff</span>
        ) : null}
      </div>
      <pre
        className={cn(
          'overflow-auto px-2.5 py-2 font-mono text-[11px] leading-4 whitespace-pre-wrap text-foreground/90',
          long && 'max-h-40',
        )}
      >
        {long ? `${lines.slice(0, 20).join('\n')}\n…` : body}
      </pre>
    </div>
  )
}

export function ApprovalCard({
  entry,
  onDecision,
}: {
  entry: PendingApproval
  onDecision: (
    approvalId: string,
    decision: ApprovalDecision,
    scope: ApprovalScope,
  ) => Promise<void>
}) {
  const { request, result } = entry
  const permission = request.permission
  const [sending, setSending] = useState<'allow' | 'deny' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())
  const denyRef = useRef<HTMLButtonElement>(null)
  const expired = !result && now >= request.expiresAt

  useEffect(() => {
    if (result) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [result])

  useEffect(() => {
    if (request.risk === 'destructive') denyRef.current?.focus()
  }, [request.risk])

  const decide = async (decision: ApprovalDecision, scope: ApprovalScope) => {
    setSending(decision)
    setError(null)
    try {
      await onDecision(request.id, decision, scope)
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not send the decision.',
      )
    } finally {
      setSending(null)
    }
  }

  const decided = result?.decision
  const disabled = Boolean(result) || expired || sending !== null

  return (
    <section
      role="group"
      aria-label={
        permission
          ? `Permission needed for ${permission.capability}`
          : `Approval needed for ${request.tool}`
      }
      aria-live="polite"
      className={cn(
        'mb-3 overflow-hidden rounded-lg border bg-card/70',
        request.risk === 'destructive'
          ? 'border-destructive/35'
          : request.risk === 'write'
            ? 'border-warn/35'
            : 'border-border/70',
      )}
    >
      <div className="flex items-start gap-3 px-3.5 py-3">
        <span
          className={cn(
            'mt-0.5 grid size-7 shrink-0 place-items-center rounded-md border',
            request.risk === 'destructive'
              ? 'border-destructive/30 bg-destructive/10 text-destructive'
              : 'border-warn/30 bg-warn/10 text-warn',
          )}
        >
          {request.risk === 'destructive' ? (
            <ShieldAlert className="size-3.5" />
          ) : (
            <AlertTriangle className="size-3.5" />
          )}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12.5px] leading-5 font-medium">
              {permission ? 'Permission needed' : 'Approval needed'}
            </span>
            <Badge
              variant="outline"
              className={cn(
                'px-1.5 py-0 font-mono text-[9px] uppercase',
                riskBadge[request.risk],
              )}
            >
              {permission ? 'permission' : riskLabel[request.risk]}
            </Badge>
            <span className="font-mono text-[11px] text-muted-2">
              {permission ? permission.capability : request.tool}
            </span>
            <span className="ml-auto">
              {result ? (
                <span className="text-[10px] text-muted-2">
                  {decided === 'allow'
                    ? result?.scope === 'forever'
                      ? 'Allowed forever'
                      : 'Allowed'
                    : decided === 'timeout'
                      ? 'Expired — denied'
                      : 'Denied'}
                </span>
              ) : expired ? (
                <span className="text-[10px] text-destructive">
                  Expired — denied
                </span>
              ) : (
                <Countdown expiresAt={request.expiresAt} />
              )}
            </span>
          </div>

          <p className="mt-1 font-mono text-[12px] break-all text-foreground/90">
            {request.summary}
          </p>
          {request.preview ? <Preview preview={request.preview} /> : null}

          {error ? (
            <p className="mt-2 text-[11px] leading-4 text-danger-text">{error}</p>
          ) : null}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={disabled}
              onClick={() => void decide('allow', 'once')}
            >
              {sending === 'allow' ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Check className="size-3.5" />
              )}
              Allow once
            </Button>
            {permission ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void decide('allow', 'forever')}
              >
                Allow forever
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void decide('allow', 'run')}
              >
                Allow {request.tool} for this run
              </Button>
            )}
            <Button
              ref={denyRef}
              type="button"
              size="sm"
              variant={request.risk === 'destructive' ? 'destructive' : 'ghost'}
              disabled={disabled}
              onClick={() => void decide('deny', 'once')}
            >
              Deny
            </Button>
            {result ? (
              <span className="text-[10px] text-muted-2">
                {result.scope === 'forever'
                  ? 'saved permanently'
                  : result.scope === 'run'
                    ? 'for this run'
                    : 'once'}
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  )
}
