// Per-session transient state. Never persist unsent files or draft text.
export function draftFor(drafts, id) {
  if (!drafts.has(id)) drafts.set(id, { input: '', attachments: [], pending: 0, error: '' })
  return drafts.get(id)
}

export function isComposing(event) {
  return Boolean(event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229 || event.nativeEvent?.keyCode === 229)
}

export async function prepareAttachments(draft, files, prepareImage, prepareDocument, update) {
  update({ pending: draft.pending + 1 })
  try {
    for (const file of files) {
      const isImage = String(file.type || '').startsWith('image/')
        || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(String(file.name || ''))
      const full = () => isImage && draft.attachments.filter((item) => item.kind === 'image').length >= 6
      try {
        if (full()) throw new Error('最多一次带 6 张图片')
        const attachment = await (isImage ? prepareImage(file) : prepareDocument(file))
        // Another drop or paste may have completed while this one was decoding.
        if (full()) throw new Error('最多一次带 6 张图片')
        if (!isImage && !String(attachment.text || '').trim()) throw new Error(file.name + ' 里没有提取到文字')
        update({ attachments: [...draft.attachments, attachment] })
      } catch (error) {
        update({ error: String(error?.message || error) })
      }
    }
  } finally {
    update({ pending: draft.pending - 1 })
  }
}

/**
 * A round is live when its transient run marker is set, or when its persisted
 * project phase still says it is executing (older records / after a reload).
 * Keeping this independent of React's transient `busy` flag is what keeps the
 * stop button and live timer available after the panel remounts mid-run.
 */
export function roundIsRunning(round) {
  if (!round || typeof round !== 'object') return false
  if (round.running === true) return true
  if (round.stopped) return false
  if (round.endedAt) return false
  const project = round.project
  if (project) {
    if (project.gate) return false
    if (project.final && project.final.status !== 'running') return false
    return project.phase !== 'done' && project.phase !== 'awaiting_user'
  }
  return (Array.isArray(round.answers) && round.answers.some((answer) => answer && answer.pending))
    || Boolean(round.host && round.host.pending)
}

/** Elapsed wall time: persisted duration for finished rounds, live for running. */
export function elapsedOfRound(round, now = Date.now()) {
  const base = Number(round && (round.elapsedMs ?? round.elapsed)) || 0
  if (round && roundIsRunning(round)) {
    const started = Number(round.runStartedAt) || Number(round.at) || now
    return base + Math.max(0, now - started)
  }
  return Math.max(0, base)
}

/** Stable comparison key for a context breakdown; used to avoid dirtying state. */
function contextKey(value) {
  if (!value || typeof value !== 'object') return ''
  return [value.total, value.system, value.tools, value.conversation]
    .map((part) => Math.max(0, Number(part) || 0))
    .join('/')
}

function pickContext(current, next) {
  if (!current) return next || null
  if (!next) return current
  return (Number(next.total) || 0) >= (Number(current.total) || 0) ? next : current
}

/**
 * Rehydrate a round from the server checkpoint after the SSE stream was lost
 * (panel remount, page refresh). The checkpoint stores worker results in a
 * separate map, so merge them back into the task objects the UI renders.
 */
export function applyCheckpointToRound(round, checkpoint, now = Date.now()) {
  if (!round || !checkpoint || typeof checkpoint !== 'object') return false
  // Time spent with the panel closed after completion is not execution time.
  const end = checkpoint.updatedAt >= round.runStartedAt && checkpoint.updatedAt <= now ? checkpoint.updatedAt : now
  const liveElapsed = elapsedOfRound(round, end)
  const project = round.project || (round.project = {})
  const results = checkpoint.results && typeof checkpoint.results === 'object' ? checkpoint.results : {}
  if (Array.isArray(checkpoint.tasks) && checkpoint.tasks.length) {
    const previous = new Map((project.tasks || []).map((task) => [task.id, task]))
    project.tasks = checkpoint.tasks.map((task, index) => {
      const item = task && typeof task === 'object' ? task : {}
      const id = String(item.id || `t${index + 1}`)
      const result = results[id] && typeof results[id] === 'object' ? results[id] : {}
      const verdict = item.verdict && typeof item.verdict === 'object'
        ? { pass: item.verdict.pass !== false, feedback: item.verdict.feedback || '' }
        : null
      return {
        ...previous.get(id),
        ...item,
        id,
        title: item.title || '',
        brief: item.brief || '',
        acceptance: item.acceptance || '',
        deliverable: item.deliverable === 'file' ? 'file' : 'text',
        format: item.format || '',
        workerId: item.workerId || '',
        workerLabel: item.workerLabel || '成员',
        workerColor: item.workerColor || '',
        workerModel: item.workerModel || '',
        text: typeof result.text === 'string' && result.text
          ? result.text
          : (typeof item.text === 'string' ? item.text : ''),
        ok: result.ok === true && (!verdict || verdict.pass !== false),
        error: result.error || '',
        errorKind: result.errorKind || '',
        ms: Number(result.ms) || 0,
        usage: result.usage || item.usage || null,
        context: pickContext(item.context, result.context),
        status: result.ok === true && verdict?.pass !== false ? 'done' : 'error',
        attempts: Number(item.attempts) || 1,
        startedAt: 0,
        reworks: Number(item.reworks) || 0,
        verifyRound: Number(item.verifyRound) || 0,
        dependsOn: Array.isArray(item.dependsOn) ? item.dependsOn : [],
        retry: null,
        retryError: '',
        retryErrorKind: '',
        retrying: false,
        reassign: null,
        reassigning: false,
        verifying: false,
        verdict,
        feedback: item.feedback || '',
      }
    })
  }
  project.leadId = checkpoint.leadId || project.leadId || ''
  project.leadLabel = checkpoint.leadLabel || project.leadLabel || ''
  project.leadModel = checkpoint.leadModel || project.leadModel || ''
  if (checkpoint.direct === true) project.direct = true
  project.planUsage = project.direct ? null : checkpoint.planUsage || project.planUsage || null
  project.planContext = checkpoint.planContext || project.planContext || null
  project.verifyContext = pickContext(project.verifyContext, checkpoint.verifyContext)
  project.verifyUsage = Array.isArray(checkpoint.verifyUsage) ? checkpoint.verifyUsage : (project.verifyUsage || [])
  project.verifyRounds = Number.isFinite(checkpoint.verifyRounds) ? checkpoint.verifyRounds : (project.verifyRounds || 0)
  project.failedMembers = Array.isArray(checkpoint.failedMembers) ? checkpoint.failedMembers : (project.failedMembers || [])
  project.failures = Array.isArray(checkpoint.failures) ? checkpoint.failures : (project.failures || [])
  const final = checkpoint.final && typeof checkpoint.final === 'object' ? checkpoint.final : null
  const gate = checkpoint.gate && typeof checkpoint.gate === 'object' ? checkpoint.gate : null
  project.gate = null
  project.stopped = checkpoint.stopped === true || Boolean(final && final.stopped === true)
  if (gate && !final && !project.stopped && !['failed', 'stopped'].includes(checkpoint.status)) {
    project.gate = gate
    project.phase = 'awaiting_user'
    project.final = null
  } else {
    project.phase = 'done'
    if (final) {
      project.final = {
        ...final,
        status: 'done',
        ok: final.ok !== false,
        aborted: final.aborted === true,
        stopped: final.stopped === true || project.stopped,
      }
      project.aborted = project.final.aborted === true
    } else {
      const stopped = checkpoint.status === 'stopped' || checkpoint.stopped === true
      project.final = {
        text: '',
        ok: false,
        error: stopped
          ? '本轮已停止，未继续执行。'
          : checkpoint.error || '页面刷新或连接中断，本轮未能完成，可以重新发送消息继续。',
        aborted: !stopped,
        stopped,
        failure: null,
        ms: 0,
        usage: null,
        context: null,
        status: 'done',
      }
      project.aborted = !stopped
      project.stopped = stopped
    }
  }
  round.stopped = project.stopped === true
  round.aborted = project.aborted === true
  round.running = false
  round.runStartedAt = 0
  round.endedAt = end
  round.elapsedMs = Math.max(liveElapsed, Number(round.elapsedMs) || 0)
  return true
}

/**
 * Apply a live checkpoint while the server run is still active. Unlike
 * applyCheckpointToRound this keeps the round live and only refreshes task
 * progress, so a remount does not freeze every task at "等待".
 */
export function applyLiveCheckpointToRound(round, checkpoint) {
  if (!round || !checkpoint || typeof checkpoint !== 'object' || !round.project) return false
  const project = round.project
  const liveTasks = Array.isArray(checkpoint.tasks) ? checkpoint.tasks : []
  let changed = false
  if (['planning', 'executing', 'verifying', 'synthesizing'].includes(checkpoint.phase) && project.phase !== checkpoint.phase) {
    project.phase = checkpoint.phase
    changed = true
  }
  const assignContext = (target, key, value) => {
    if (value === undefined) return
    if (contextKey(target[key]) === contextKey(value)) return
    target[key] = value
    changed = true
  }
  assignContext(project, 'planContext', checkpoint.planContext)
  if (checkpoint.verifyContext !== undefined) {
    const nextVerify = pickContext(project.verifyContext, checkpoint.verifyContext)
    if (contextKey(nextVerify) !== contextKey(project.verifyContext)) {
      project.verifyContext = nextVerify
      changed = true
    }
  }
  if (!liveTasks.length) return changed
  const existing = Array.isArray(project.tasks) ? project.tasks : []
  const byId = new Map(existing.map((task) => [task.id, task]))
  if (existing.length !== liveTasks.length) changed = true
  project.tasks = liveTasks.map((current, index) => {
    const task = byId.get(current.id)
    if (!task || task !== existing[index]) changed = true
    const next = task ? { ...task } : { ...current, steps: [] }
    // A rework/retry starts a new attempt; never carry the previous attempt's
    // context peak into it. The task-start SSE handler does the same.
    if (Number.isFinite(current.attempts) && Number.isFinite(next.attempts) && current.attempts > next.attempts) {
      next.context = null
      changed = true
    }
    const assign = (key, value) => {
      if (value === undefined) return
      if (next[key] !== value) {
        next[key] = value
        changed = true
      }
    }
    if (typeof current.status === 'string' && current.status) assign('status', current.status)
    const result = checkpoint.results?.[current.id]
    if (result && ['done', 'error'].includes(current.status)) {
      for (const key of ['ok', 'error', 'text', 'usage', 'ms']) assign(key, result[key])
      const nextContext = pickContext(next.context, result.context)
      if (contextKey(nextContext) !== contextKey(next.context)) {
        next.context = nextContext
        changed = true
      }
    } else if (typeof current.text === 'string') assign('text', current.text)
    const liveContext = pickContext(next.context, current.context)
    if (contextKey(liveContext) !== contextKey(next.context)) {
      next.context = liveContext
      changed = true
    }
    if (typeof current.currentTool === 'string') assign('currentTool', current.currentTool)
    if (typeof current.reasoning === 'string') assign('reasoning', current.reasoning)
    if (typeof current.workerLabel === 'string' && current.workerLabel) assign('workerLabel', current.workerLabel)
    if (typeof current.workerId === 'string' && current.workerId) assign('workerId', current.workerId)
    if (typeof current.workerColor === 'string' && current.workerColor) assign('workerColor', current.workerColor)
    if (typeof current.workerModel === 'string' && current.workerModel) assign('workerModel', current.workerModel)
    if (Number.isFinite(current.attempts)) assign('attempts', current.attempts)
    if (current.verdict) assign('verdict', current.verdict)
    if (typeof current.feedback === 'string') assign('feedback', current.feedback)
    if (typeof current.verifying === 'boolean') assign('verifying', current.verifying)
    if ((!Array.isArray(next.steps) || !next.steps.length) && next.currentTool) {
      next.steps = [{
        kind: 'tool',
        name: '',
        summary: next.currentTool,
        status: next.status === 'running' ? 'running' : 'done',
      }]
      changed = true
    }
    return next
  })
  return changed
}

export function finishRound(round, projectMode) {
  if (round) {
    round.running = false
    round.runStartedAt = 0
    round.endedAt = Date.now()
  }
  if (projectMode) {
    const project = round.project
    if (project && round.stopped) project.gate = null
    if (project && !project.gate) {
      project.phase = 'done'
      if (!project.final) {
        if (project.stopped || round.stopped) {
          project.aborted = true
          project.stopped = true
          project.final = {
            text: '',
            ok: false,
            error: '本轮已由用户停止',
            aborted: true,
            stopped: true,
            failure: null,
            ms: 0,
            usage: null,
            context: null,
            status: 'done',
          }
        } else if (project.aborted) {
          project.final = {
            text: '',
            ok: false,
            error: (project.failure && project.failure.error) || '本轮已中止',
            aborted: true,
            stopped: false,
            failure: project.failure || null,
            ms: 0,
            usage: null,
            context: null,
            status: 'done',
          }
        } else {
          project.final = {
            text: '',
            ok: false,
            error: round.error || '没有收到主管的答案（上游可能中断）。',
            ms: 0,
            usage: null,
            status: 'done',
          }
        }
      } else if (project.final.status === 'running') {
        project.final.status = 'done'
        project.final.ok = false
        project.final.stopped = Boolean(round.stopped || project.stopped)
        project.final.aborted = true
        project.final.error = project.final.stopped ? '本轮已由用户停止' : '连接中断，未收到完整答案。'
      } else if (round.stopped || project.stopped) {
        project.stopped = true
        project.aborted = true
        project.final.stopped = true
        project.final.aborted = true
        if (!project.final.error) project.final.error = '本轮已由用户停止'
      }
    }
  } else {
    for (const answer of round.answers || []) {
      if (!answer.pending) continue
      answer.pending = false
      if (round.stopped) {
        answer.stopped = true
        if (answer.text) {
          answer.ok = true
          answer.error = ''
        } else {
          answer.ok = false
          answer.error = '已停止'
        }
      } else {
        answer.ok = false
        answer.error = '没有收到回答'
      }
    }
    if (round.host && round.host.pending) {
      round.host.pending = false
      if (round.stopped) {
        round.host.stopped = true
        if (round.host.text) {
          round.host.ok = true
          round.host.error = ''
        } else {
          round.host.ok = false
          round.host.error = '已停止'
        }
      } else {
        round.host.ok = false
        round.host.error = '没有收到主持人的汇总'
      }
    }
  }
}

export function recoverInterrupted(round) {
  round.elapsedMs = elapsedOfRound(round)
  round.stopped = true
  round.error = '页面刷新或连接中断，未能恢复本轮。'
  finishRound(round, Boolean(round.project))
}

// The server records complete seat events, not transient deltas. Replaying the
// same checkpoint is idempotent and keeps any locally persisted trace details.
export function replayDebate(round, checkpoint, active = false) {
  const previous = new Map((round.answers || []).map((answer) => [answer.id, answer]))
  const init = (seat, old) => ({ pending: true, text: '', ...old, ...seat })
  const contextTotal = (value) => Math.max(0, Number(value && value.total) || 0)
  const keepPeak = (target, context) => {
    if (!target || !context) return
    if (!target.context || contextTotal(context) >= contextTotal(target.context)) target.context = context
  }
  for (const event of checkpoint.events || []) {
    if (event.type === 'round-start') {
      round.answers = (event.seats || []).map((seat) => init(seat, previous.get(seat.id)))
      if (event.host) round.host = init(event.host, round.host)
    } else if (event.type === 'seat-context') {
      const seat = round.answers.find((answer) => answer.id === event.id)
      keepPeak(seat, event.context)
    } else if (event.type === 'host-context') {
      keepPeak(round.host, event.context)
    } else if (event.type === 'seat-done') {
      const seat = round.answers.find((answer) => answer.id === event.id)
      if (seat) {
        const previousContext = seat.context
        Object.assign(seat, event.result, { pending: false })
        if (previousContext && contextTotal(previousContext) > contextTotal(seat.context)) seat.context = previousContext
      }
    } else if (event.type === 'host-start' || event.type === 'host-done') {
      const { id, label, model, color } = event
      if (!round.host) round.host = init({ id, label, model, color })
      if (event.type === 'host-done') {
        const previousContext = round.host.context
        Object.assign(round.host, event.result, { pending: false })
        if (previousContext && contextTotal(previousContext) > contextTotal(round.host.context)) round.host.context = previousContext
      }
    } else if (event.type === 'failed') round.error = event.error
    else if (event.type === 'all-done' && event.stopped) round.stopped = true
  }
  if (active) return
  if (checkpoint.error) round.error = checkpoint.error
  if (checkpoint.status === 'stopped') round.stopped = true
  const end = checkpoint.updatedAt >= round.runStartedAt && checkpoint.updatedAt <= Date.now() ? checkpoint.updatedAt : Date.now()
  round.elapsedMs = elapsedOfRound(round, end)
  finishRound(round, false)
  round.endedAt = end
}
