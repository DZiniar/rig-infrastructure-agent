import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  FileCog,
  FolderLock,
  FolderOpen,
  Loader2,
  PlugZap,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  Terminal,
} from 'lucide-react'
import { isSshConfigured, normalizeCommand } from '@rig/shared'
import type {
  Project,
  ProjectPermissions,
  ProjectPermissionsState,
  SshSession,
} from '@rig/shared'
import { ProjectEmptyState } from '@/components/ProjectEmptyState'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { PageShell } from './PageShell'

const focusRing =
  'outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

function Switch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean
  disabled?: boolean
  label: string
  onChange: (next: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-6 w-10 shrink-0 rounded-full border transition-colors disabled:opacity-50',
        focusRing,
        checked
          ? 'border-ring/50 bg-ring/70'
          : 'border-border/70 bg-secondary/80',
      )}
    >
      <span
        className={cn(
          'absolute top-0.5 left-0.5 size-[18px] rounded-full bg-background shadow-sm transition-transform',
          checked && 'translate-x-4',
        )}
      />
    </button>
  )
}

function PermissionRow({
  title,
  description,
  checked,
  disabled,
  warning,
  onChange,
}: {
  title: string
  description: string
  checked: boolean
  disabled?: boolean
  warning?: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-[12.5px] leading-4 font-medium">{title}</span>
          {warning ? (
            <Badge variant="warning" className="px-1.5 font-mono text-[9px] uppercase">
              Wider access
            </Badge>
          ) : null}
        </div>
        <p className="mt-1 text-[11px] leading-4 text-muted-2">{description}</p>
      </div>
      <Switch
        checked={checked}
        disabled={disabled}
        label={title}
        onChange={onChange}
      />
    </div>
  )
}

export function PermissionsPage({
  project,
  onCreateProject,
  onOpenSetup,
}: {
  project: Project | null
  onCreateProject?: () => void
  onOpenSetup?: () => void
}) {
  const [state, setState] = useState<ProjectPermissionsState | null>(null)
  const [config, setConfig] = useState<ProjectPermissions | null>(null)
  const [saved, setSaved] = useState<ProjectPermissions | null>(null)
  const [commandText, setCommandText] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [session, setSession] = useState<SshSession | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const projectId = project?.id ?? null
  const directory = project?.directory ?? null

  useEffect(() => {
    if (!projectId || !directory) {
      setState(null)
      setConfig(null)
      setSaved(null)
      setError(null)
      return
    }

    let cancelled = false
    setLoading(true)
    setError(null)
    void window.rig
      .getProjectPermissions(projectId)
      .then((next) => {
        if (cancelled) return
        setState(next)
        setConfig(next.config)
        setSaved(next.config)
        setCommandText(next.config.exec.commands.join(', '))
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setError(
          cause instanceof Error
            ? cause.message
            : 'Could not read the permissions file.',
        )
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [projectId, directory])

  // The session follows the project: main reconnects a saved target and pushes
  // every transition, so the panel never shows a stale state.
  useEffect(() => {
    if (!projectId) {
      setSession(null)
      return
    }

    let cancelled = false
    void window.rig
      .getSshSession(projectId)
      .then((next) => {
        if (!cancelled) setSession(next)
      })
      .catch(() => undefined)

    const unsubscribe = window.rig.onSshSession((next) => {
      if (next.projectId === projectId) setSession(next)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [projectId])

  const reload = async () => {
    if (!projectId) return
    setLoading(true)
    setError(null)
    try {
      const next = await window.rig.getProjectPermissions(projectId)
      setState(next)
      setConfig(next.config)
      setSaved(next.config)
      setCommandText(next.config.exec.commands.join(', '))
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not read the permissions file.',
      )
    } finally {
      setLoading(false)
    }
  }

  const save = async () => {
    if (!projectId || !config) return
    setSaving(true)
    setError(null)
    try {
      const next = await window.rig.saveProjectPermissions(projectId, config)
      setState(next)
      setConfig(next.config)
      setSaved(next.config)
      setCommandText(next.config.exec.commands.join(', '))
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not save the permissions file.',
      )
    } finally {
      setSaving(false)
    }
  }

  const setRead = (key: 'workspace' | 'external', value: boolean) => {
    setConfig((current) =>
      current
        ? { ...current, read: { ...current.read, [key]: value } }
        : current,
    )
  }

  const setWrite = (value: boolean) => {
    setConfig((current) =>
      current
        ? { ...current, write: { ...current.write, workspace: value } }
        : current,
    )
  }

  const setExecEnabled = (value: boolean) => {
    setConfig((current) =>
      current
        ? { ...current, exec: { ...current.exec, enabled: value } }
        : current,
    )
  }

  const setExecCommands = (value: string) => {
    setCommandText(value)
    const commands: string[] = []
    for (const item of value.split(/[,\s]+/)) {
      const command = normalizeCommand(item)
      if (command && !commands.includes(command)) commands.push(command)
    }
    setConfig((current) =>
      current ? { ...current, exec: { ...current.exec, commands } } : current,
    )
  }

  const setSsh = <K extends keyof ProjectPermissions['ssh']>(
    key: K,
    value: ProjectPermissions['ssh'][K],
  ) => {
    setConfig((current) =>
      current ? { ...current, ssh: { ...current.ssh, [key]: value } } : current,
    )
  }

  const setInfra = <K extends keyof ProjectPermissions['infra']>(
    key: K,
    value: ProjectPermissions['infra'][K],
  ) => {
    setConfig((current) =>
      current ? { ...current, infra: { ...current.infra, [key]: value } } : current,
    )
  }

  const reconnect = async () => {
    if (!projectId) return
    setChecking(true)
    setError(null)
    try {
      setSession(await window.rig.connectSsh(projectId))
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not open the SSH session.',
      )
    } finally {
      setChecking(false)
    }
  }

  if (!project) {
    return (
      <PageShell title="Permissions" project={null}>
        <div className="flex min-h-[380px]">
          <ProjectEmptyState onCreate={onCreateProject} />
        </div>
      </PageShell>
    )
  }

  if (!directory) {
    return (
      <PageShell title="Permissions" project={project}>
        <div className="rounded-xl border border-warn/35 bg-warn/5 p-5">
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-warn/35 bg-warn/10 text-warn">
              <FolderLock className="size-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-[14px] leading-5 font-semibold">
                This project has no folder
              </h2>
              <p className="mt-1 max-w-xl text-[12px] leading-5 text-muted-foreground">
                Permissions live in <code className="font-mono">.rig/permissions.json</code>{' '}
                inside the project folder. Attach a folder first, then Rig can
                create the file and the agent can apply it.
              </p>
              {onOpenSetup ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onOpenSetup}
                  className="mt-4"
                >
                  <FolderOpen className="size-3.5" />
                  Open project setup
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      </PageShell>
    )
  }

  const dirty =
    (config !== null &&
      saved !== null &&
      JSON.stringify(config) !== JSON.stringify(saved)) ||
    Boolean(state?.exists && state.error)
  const externalEnabled = config?.read.external === true
  const workspaceEnabled = config?.read.workspace === true
  const writeEnabled = config?.write.workspace === true
  const execEnabled = config?.exec.enabled === true
  const ssh = config?.ssh ?? null
  const sshEnabled = ssh?.enabled === true
  const sshReady = ssh ? isSshConfigured(ssh) : false
  const infra = config?.infra ?? null
  const infraEnabled = infra?.enabled === true
  const dockerEnabled = infra?.docker === true

  return (
    <PageShell
      title="Permissions"
      project={project}
      actions={
        <Badge variant={state?.exists ? 'success' : 'outline'}>
          {state?.exists ? 'Config active' : 'Not created'}
        </Badge>
      }
    >
      <div className="space-y-6">
        <div>
          <p className="text-[11px] font-medium tracking-[0.12em] text-muted-2 uppercase">
            Project policy
          </p>
          <h2 className="mt-1 text-[22px] leading-7 font-semibold tracking-tight">
            What {project.name} may do
          </h2>
          <p className="mt-1 max-w-2xl text-[13px] leading-5 text-muted-foreground">
            Permissions are a file in the project folder, not a database row.
            Rig reads it on every agent run, so a change applies to the next
            message and travels with the checkout.
          </p>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-card px-4 py-4 text-[12px] text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            Reading the permissions file…
          </div>
        ) : (
          <>
            <section className="rounded-xl border border-border/70 bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="flex items-center gap-2 text-[13px] leading-5 font-semibold">
                    <FileCog className="size-3.5 text-muted-foreground" />
                    Permissions file
                  </h2>
                  <p className="mt-0.5 text-[11px] leading-4 text-muted-2">
                    Rig uses the conservative defaults until this file exists.
                  </p>
                </div>
                <div className="flex shrink-0 gap-1.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => void reload()}
                    disabled={saving}
                    aria-label="Reload permissions from disk"
                  >
                    <RefreshCw className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void save()}
                    disabled={saving || !config || !dirty}
                  >
                    {saving ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Save className="size-3.5" />
                    )}
                    {state?.exists ? 'Save' : 'Create file'}
                  </Button>
                </div>
              </div>

              <div className="mt-3 rounded-md bg-secondary/40 px-3 py-2">
                <p className="font-mono text-[11px] break-all text-foreground/90">
                  {state?.path ?? directory}
                </p>
                <p className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-2">
                  {state?.exists ? (
                    <>
                      <CheckCircle2 className="size-3 text-ring" />
                      Picked up from the project folder
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="size-3 text-warn" />
                      No file yet; defaults are in effect until you save
                    </>
                  )}
                </p>
              </div>

              {state?.error ? (
                <p className="mt-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11px] leading-4 text-danger-text">
                  {state.error}
                </p>
              ) : null}
            </section>

            <section className="rounded-xl border border-border/70 bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-[13px] leading-5 font-semibold">
                    <ShieldCheck className="size-3.5 text-muted-foreground" />
                    Read access
                  </h2>
                  <p className="mt-0.5 text-[11px] leading-4 text-muted-2">
                    Applies to the agent's read-only tools
                  </p>
                </div>
                {dirty ? (
                  <Badge variant="warning" className="shrink-0">
                    Unsaved
                  </Badge>
                ) : null}
              </div>

              <div className="mt-3 divide-y divide-border/60">
                <PermissionRow
                  title="Project folder"
                  description={
                    workspaceEnabled
                      ? 'read_file, list_directory and search_workspace can stay inside the project folder.'
                      : 'Inside the project folder is closed: no listing, search or relative reads.'
                  }
                  checked={workspaceEnabled}
                  disabled={saving}
                  onChange={(next) => setRead('workspace', next)}
                />
                <PermissionRow
                  title="External folders"
                  description={
                    externalEnabled
                      ? 'read_file accepts absolute paths and paths outside the project, such as another checkout or /etc.'
                      : 'read_file is limited to the project folder. Turn this on to read any folder the operating system allows.'
                  }
                  checked={externalEnabled}
                  warning={externalEnabled}
                  disabled={saving}
                  onChange={(next) => setRead('external', next)}
                />
              </div>

              {externalEnabled ? (
                <p className="mt-3 flex items-start gap-2 rounded-md border border-warn/35 bg-warn/5 px-3 py-2 text-[11px] leading-4 text-muted-foreground">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warn" />
                  External reads follow the desktop user's OS access. Secret
                  files such as <span className="font-mono">.env</span> and
                  private keys are still refused, but other sensitive files are
                  not filtered.
                </p>
              ) : null}

              {!workspaceEnabled && !externalEnabled ? (
                <p className="mt-3 flex items-start gap-2 rounded-md border border-destructive/35 bg-destructive/10 px-3 py-2 text-[11px] leading-4 text-danger-text">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  All reads are off. The agent will have no file tools and will
                  rely on the project context only.
                </p>
              ) : null}
            </section>

            <section className="rounded-xl border border-border/70 bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-[13px] leading-5 font-semibold">
                    <FileCog className="size-3.5 text-muted-foreground" />
                    Write access
                  </h2>
                  <p className="mt-0.5 text-[11px] leading-4 text-muted-2">
                    write_file creates or replaces files; every write asks first
                  </p>
                </div>
              </div>

              <div className="mt-3 divide-y divide-border/60">
                <PermissionRow
                  title="Project folder"
                  description={
                    writeEnabled
                      ? 'write_file may create and replace files inside the project folder. Each call pauses for approval.'
                      : 'write_file is off. Turn this on to let the agent propose changes inside the project folder.'
                  }
                  checked={writeEnabled}
                  warning={writeEnabled}
                  disabled={saving}
                  onChange={setWrite}
                />
              </div>
            </section>

            <section className="rounded-xl border border-border/70 bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-[13px] leading-5 font-semibold">
                    <ShieldCheck className="size-3.5 text-muted-foreground" />
                    Approvals
                  </h2>
                  <p className="mt-0.5 text-[11px] leading-4 text-muted-2">
                    Which tool risks stop for a decision
                  </p>
                </div>
                <Badge variant="outline" className="shrink-0">
                  Read-only
                </Badge>
              </div>

              <div className="mt-3 divide-y divide-border/60">
                {[
                  ['read', 'Automatic', 'Listing, reading and searching never prompt.'],
                  ['write', 'Asks first', 'write_file pauses with a diff before it runs.'],
                  [
                    'destructive',
                    'Always asks',
                    'run_command pauses with the exact argv; this cannot be turned off.',
                  ],
                ].map(([risk, mode, description]) => (
                  <div
                    key={risk}
                    className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <span className="font-mono text-[12px] font-medium">
                        {risk}
                      </span>
                      <p className="mt-1 text-[11px] leading-4 text-muted-2">
                        {description}
                      </p>
                    </div>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {mode}
                    </span>
                  </div>
                ))}
              </div>
            </section>

            <section className="rounded-xl border border-border/70 bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-[13px] leading-5 font-semibold">
                    <Terminal className="size-3.5 text-muted-foreground" />
                    Command access
                  </h2>
                  <p className="mt-0.5 text-[11px] leading-4 text-muted-2">
                    Bare binary names only; no shell or paths. sudo is remote-only
                  </p>
                </div>
                {dirty ? (
                  <Badge variant="warning" className="shrink-0">
                    Unsaved
                  </Badge>
                ) : null}
              </div>

              <div className="mt-3 divide-y divide-border/60">
                <PermissionRow
                  title="Allowlisted commands"
                  description={
                    execEnabled
                      ? 'run_command may start only the binaries listed below, in the project folder, with no shell and no stdin.'
                      : 'run_command is off. Turning it on lets the agent run the listed binaries.'
                  }
                  checked={execEnabled}
                  warning={execEnabled}
                  disabled={saving}
                  onChange={setExecEnabled}
                />
              </div>

              <label
                htmlFor="exec-commands"
                className="mt-3 block text-[11px] font-medium text-muted-foreground"
              >
                Commands
              </label>
              <Textarea
                id="exec-commands"
                rows={3}
                spellCheck={false}
                value={commandText}
                disabled={saving || !execEnabled}
                onChange={(event) => setExecCommands(event.target.value)}
                placeholder="git, docker, kubectl, terraform"
                className="mt-1.5 min-h-16 font-mono text-[12px]"
              />
              <p className="mt-1.5 text-[11px] leading-4 text-muted-2">
                Entries become binary names resolved through PATH. Shells,
                env, xargs and paths are dropped when the file is saved. sudo
                is kept for remote SSH commands; the local runner refuses it.
              </p>

              {execEnabled ? (
                <p className="mt-3 flex items-start gap-2 rounded-md border border-warn/35 bg-warn/5 px-3 py-2 text-[11px] leading-4 text-muted-foreground">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warn" />
                  Allowlisted commands run only after a per-call confirmation in
                  the chat. The list still decides which binaries are possible,
                  so keep it small and read-only where you can.
                </p>
              ) : null}
            </section>

            <section className="rounded-xl border border-border/70 bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-[13px] leading-5 font-semibold">
                    <Terminal className="size-3.5 text-muted-foreground" />
                    SSH target
                  </h2>
                  <p className="mt-0.5 text-[11px] leading-4 text-muted-2">
                    Inspect one remote host with the same read tools; writes and
                    commands stay separate switches
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                  {sshEnabled && !sshReady ? (
                    <Badge variant="warning">Incomplete</Badge>
                  ) : session?.status === 'connected' ? (
                    <Badge variant="success">Connected</Badge>
                  ) : session?.status === 'error' ? (
                    <Badge variant="warning">Failed</Badge>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void reconnect()}
                    disabled={
                      checking || dirty || !sshEnabled || !sshReady || saving
                    }
                    title={
                      dirty ? 'Save the target before reconnecting.' : undefined
                    }
                    className="h-7 px-2 text-[11px]"
                  >
                    {checking ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <PlugZap className="size-3.5" />
                    )}
                    {session?.status === 'connected' ? 'Reconnect' : 'Connect'}
                  </Button>
                </div>
              </div>

              <div className="mt-3 divide-y divide-border/60">
                <PermissionRow
                  title="Remote access"
                  description={
                    sshEnabled
                      ? 'The agent may open an SSH connection and use ssh_list_directory, ssh_read_file and ssh_search_workspace inside the remote workspace.'
                      : 'SSH is off. Turn it on to let the agent inspect one remote host over SSH.'
                  }
                  checked={sshEnabled}
                  warning={sshEnabled}
                  disabled={saving}
                  onChange={(next) => setSsh('enabled', next)}
                />
              </div>

              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="grid gap-1.5 text-[11px] font-medium text-muted-foreground">
                  Host
                  <Input
                    value={ssh?.host ?? ''}
                    disabled={saving}
                    spellCheck={false}
                    placeholder="deploy.example.com"
                    onChange={(event) => setSsh('host', event.target.value)}
                    className="font-mono text-[12px]"
                  />
                </label>
                <label className="grid gap-1.5 text-[11px] font-medium text-muted-foreground">
                  Port
                  <Input
                    type="number"
                    min={1}
                    max={65535}
                    value={ssh?.port ?? 22}
                    disabled={saving}
                    onChange={(event) =>
                      setSsh('port', Number(event.target.value) || 22)
                    }
                    className="font-mono text-[12px]"
                  />
                </label>
                <label className="grid gap-1.5 text-[11px] font-medium text-muted-foreground">
                  User
                  <Input
                    value={ssh?.user ?? ''}
                    disabled={saving}
                    spellCheck={false}
                    placeholder="deploy"
                    onChange={(event) => setSsh('user', event.target.value)}
                    className="font-mono text-[12px]"
                  />
                </label>
                <label className="grid gap-1.5 text-[11px] font-medium text-muted-foreground">
                  Remote workspace
                  <Input
                    value={ssh?.workspace ?? ''}
                    disabled={saving}
                    spellCheck={false}
                    placeholder="/srv/app"
                    onChange={(event) => setSsh('workspace', event.target.value)}
                    className="font-mono text-[12px]"
                  />
                </label>
                <label className="grid gap-1.5 text-[11px] font-medium text-muted-foreground">
                  Private key (agent host)
                  <Input
                    value={ssh?.identityFile ?? ''}
                    disabled={saving}
                    spellCheck={false}
                    placeholder="~/.ssh/id_ed25519"
                    onChange={(event) =>
                      setSsh('identityFile', event.target.value)
                    }
                    className="font-mono text-[12px]"
                  />
                </label>
                <label className="grid gap-1.5 text-[11px] font-medium text-muted-foreground">
                  known_hosts (agent host)
                  <Input
                    value={ssh?.knownHosts ?? ''}
                    disabled={saving}
                    spellCheck={false}
                    placeholder="~/.ssh/known_hosts"
                    onChange={(event) =>
                      setSsh('knownHosts', event.target.value)
                    }
                    className="font-mono text-[12px]"
                  />
                </label>
              </div>

              {session && session.status !== 'disconnected' ? (
                <p
                  className={cn(
                    'mt-3 flex items-start gap-2 rounded-md border px-3 py-2 text-[11px] leading-4',
                    session.status === 'connected'
                      ? 'border-ring/30 bg-ring/5 text-muted-foreground'
                      : session.status === 'error'
                        ? 'border-destructive/35 bg-destructive/10 text-danger-text'
                        : 'border-border/60 bg-secondary/40 text-muted-foreground',
                  )}
                >
                  {session.status === 'connecting' ? (
                    <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin" />
                  ) : session.status === 'connected' ? (
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-ring" />
                  ) : (
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  )}
                  {session.status === 'connected'
                    ? `Session verified for ${session.user}@${session.host}:${session.port}. The agent reconnects it automatically on project open and before a run.`
                    : session.status === 'connecting'
                      ? `Checking ${session.user}@${session.host}…`
                      : (session.error ?? 'The SSH check failed.')}
                </p>
              ) : null}

              <div className="mt-3 divide-y divide-border/60 border-t border-border/60">
                <PermissionRow
                  title="Remote writes"
                  description={
                    ssh?.write
                      ? 'ssh_write_file may create and replace files inside the remote workspace. Each call pauses for approval.'
                      : 'Remote writes are off. The SSH tools can only read files.'
                  }
                  checked={ssh?.write === true}
                  warning={ssh?.write === true}
                  disabled={saving || !sshEnabled}
                  onChange={(next) => setSsh('write', next)}
                />
                <PermissionRow
                  title="Remote commands"
                  description={
                    ssh?.exec
                      ? 'ssh_run_command may run the project allowlist on the remote host. Every call pauses for approval.'
                      : 'Remote commands are off. Turn this on to reuse the command allowlist over SSH.'
                  }
                  checked={ssh?.exec === true}
                  warning={ssh?.exec === true}
                  disabled={saving || !sshEnabled}
                  onChange={(next) => setSsh('exec', next)}
                />
              </div>

              <p className="mt-3 flex items-start gap-2 rounded-md border border-warn/35 bg-warn/5 px-3 py-2 text-[11px] leading-4 text-muted-foreground">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warn" />
                Host keys are checked against known_hosts and passwords are not
                supported. Use a dedicated read-only key, or add the host with
                <span className="font-mono"> ssh-keyscan </span>
                before enabling this.
              </p>
            </section>

            <section className="rounded-xl border border-border/70 bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-[13px] leading-5 font-semibold">
                    <Server className="size-3.5 text-muted-foreground" />
                    Host inventory
                  </h2>
                  <p className="mt-0.5 text-[11px] leading-4 text-muted-2">
                    Read-only facts about the machine where the agent runs
                  </p>
                </div>
                {dirty ? (
                  <Badge variant="warning" className="shrink-0">
                    Unsaved
                  </Badge>
                ) : null}
              </div>

              <div className="mt-3 divide-y divide-border/60">
                <PermissionRow
                  title="Infrastructure tools"
                  description={
                    infraEnabled
                      ? 'infra_overview, infra_resources, infra_network, infra_ports, infra_processes and infra_services may inspect the local host. Every call is read-only.'
                      : 'Host inventory is off. Turn it on to let the agent check CPU, memory, disks, network, ports, processes and services.'
                  }
                  checked={infraEnabled}
                  warning={infraEnabled}
                  disabled={saving}
                  onChange={(next) => {
                    setInfra('enabled', next)
                    if (!next) setInfra('docker', false)
                  }}
                />
                <PermissionRow
                  title="Docker daemon"
                  description={
                    dockerEnabled
                      ? 'docker_overview, docker_containers, docker_inspect, docker_logs, docker_stats, docker_images, docker_networks and docker_volumes may read the Docker daemon of the project host: the local machine, or the configured SSH target when SSH and remote commands are on. They cannot change a container.'
                      : 'Docker state is off. The socket is host-wide, so it stays a separate switch from host inventory.'
                  }
                  checked={dockerEnabled}
                  warning={dockerEnabled}
                  disabled={saving || !infraEnabled}
                  onChange={(next) => setInfra('docker', next)}
                />
              </div>

              <p className="mt-3 flex items-start gap-2 rounded-md border border-warn/35 bg-warn/5 px-3 py-2 text-[11px] leading-4 text-muted-foreground">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warn" />
                The tools run where the agent service runs, which may differ
                from this desktop. With an SSH target and remote commands on,
                the Docker tools read that host instead of the local daemon.
                Docker read access exposes container logs and labels; the
                inspect tool deliberately omits environment variables.
              </p>
            </section>

            <section className="rounded-xl border border-border/70 bg-card p-4">
              <h2 className="text-[13px] leading-5 font-semibold">Config shape</h2>
              <p className="mt-0.5 text-[11px] leading-4 text-muted-2">
                Committed with the project; edit it here or by hand.
              </p>
              <pre className="mt-3 overflow-x-auto rounded-md bg-secondary/40 px-3 py-2 font-mono text-[11px] leading-5 text-foreground/90">
{JSON.stringify(config ?? {}, null, 2)}
              </pre>
            </section>
          </>
        )}

        {error ? (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] text-danger-text">
            {error}
          </p>
        ) : null}

        <p className="text-[11px] leading-4 text-muted-2">
          The file is checked on every run. A malformed file falls back to the
          safe defaults (project reads on, external reads off), and write and
          destructive tools still ask for approval.
        </p>
      </div>
    </PageShell>
  )
}
