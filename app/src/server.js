// Loopback API backend for the native round-table panel: it serves the JSON /
// SSE routes the panel needs plus the static assets and shared client modules.
// There is no standalone web page anymore; the DSH plugin proxies these routes.
//
//   GET  /api/status              seats + limits (keys never leave the machine)
//   POST /api/providers/add       {label, endpoint, model, key?}
//   POST /api/providers/update    {id, label?, endpoint?, model?, key?}
//   POST /api/providers/remove    {id}
//   POST /api/models              {id, endpoint?, key?}  → the provider's /models
//   POST /api/extract             {name, data}            → text of an uploaded file
//   POST /api/ask                 {rounds?, question?, images?, targets?, mode?}
//   POST /api/ask/stream          同 /api/ask，但用 SSE 边生成边推
//   POST /api/runs/abort          {runId} → 用户停止进行中的一次流式生成
//   GET  /api/runs/status?runId=  → 检查一次运行是否仍在进行，并返回检查点
//   POST /api/title               {targetId?, question, answer?} → 模型生成的会话标题

import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { addProvider, describe, mergeModelCapacities, removeProvider, updateProvider } from './roster.js'
import { ask, callProvider } from './chat.js'
import { runProjectStream } from './project.js'
import { runDebateStream } from './debate.js'
import { fetchModels } from './models.js'
import { clipText, extractText } from './extract.js'
import { createConfigStore } from './config.js'
import { PRESET_SKILLS, SKILL_LIMITS, pickSkills } from './skills.js'
import { runHarnessAgent } from './harness.js'
import { prepareHarness } from './harness-bridge.js'
import { generateTitle } from './title.js'

const MAX_BODY_BYTES = 40 * 1024 * 1024
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

export const DEFAULT_PORT = 4400
const DEFAULT_PUBLIC_DIR = resolve(fileURLToPath(new URL('../public/', import.meta.url)))

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    let total = 0
    const chunks = []
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        rejectBody(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    req.on('error', rejectBody)
  })
}

async function readJson(req) {
  const raw = await readBody(req)
  if (!raw) return {}
  const parsed = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('请求体必须是对象')
  return parsed
}

/**
 * @param {{
 *   dataDir?: string,
 *   publicDir?: string,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 * }} [options]
 */
export function createApp(options = {}) {
  const publicDir = resolve(options.publicDir || DEFAULT_PUBLIC_DIR)
  const dataDir = resolve(options.dataDir || join(process.cwd(), 'data'))
  const store = createConfigStore(join(dataDir, 'config.json'))
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const timeoutMs = options.timeoutMs
  // Test seams: production always uses the bundled project/debate engines.
  const runProjectStreamImpl = typeof options.runProjectStream === 'function' ? options.runProjectStream : runProjectStream
  const runDebateStreamImpl = typeof options.runDebateStream === 'function' ? options.runDebateStream : runDebateStream
  const runsDir = join(dataDir, 'runs')
  // Project/debate streams that are currently generating, keyed by runId. The
  // controller is aborted by POST /api/runs/abort or when the client goes away.
  const activeRuns = new Map()

  function newRunId() {
    return `run_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  }

  function runPath(runId) {
    return join(runsDir, `${runId}.json`)
  }

  function readRun(runId) {
    if (typeof runId !== 'string' || !/^run_[a-z0-9]+$/.test(runId)) return null
    try {
      return JSON.parse(readFileSync(runPath(runId), 'utf8'))
    } catch {
      return null
    }
  }

  function writeRun(doc) {
    try {
      mkdirSync(runsDir, { recursive: true })
      writeFileSync(runPath(doc.runId), JSON.stringify(doc), 'utf8')
    } catch {
      /* 检查点写失败不阻塞主流程 */
    }
  }

  function statusPayload() {
    return { ...describe(store.read()), configPath: store.file, capabilities: ['harness-tools'] }
  }

  /** Serve a file from publicDir, guarding against ../ escape. */
  async function serveStatic(req, res, pathname) {
    const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '')
    const target = normalize(join(publicDir, relative))
    if (!target.startsWith(publicDir + sep) && target !== publicDir) {
      sendJson(res, 403, { ok: false, error: 'forbidden' })
      return
    }
    try {
      const info = await stat(target)
      if (!info.isFile()) throw new Error('not a file')
      const body = await readFile(target)
      res.writeHead(200, {
        'content-type': CONTENT_TYPES[extname(target).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-store',
        'content-length': body.length,
      })
      res.end(req.method === 'HEAD' ? undefined : body)
    } catch {
      sendJson(res, 404, { ok: false, error: 'not found' })
    }
  }

  async function route(req, res, pathname) {
    if (pathname === '/api/status') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      }
      return sendJson(res, 200, statusPayload())
    }

    if (pathname === '/api/skills') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      }
      return sendJson(res, 200, {
        ok: true,
        perCard: SKILL_LIMITS.perCard,
        skills: PRESET_SKILLS.map(({ id, name, description }) => ({ id, name, description })),
      })
    }

    if (pathname === '/api/providers/add') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      const body = await readJson(req)
      const result = addProvider(store.read(), body)
      if (!result.ok) return sendJson(res, result.error.includes('最多') ? 409 : 400, { ok: false, error: result.error })
      store.write(result.roster)
      return sendJson(res, 201, { ...statusPayload(), added: result.provider.id })
    }

    if (pathname === '/api/providers/update') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      const body = await readJson(req)
      const result = updateProvider(store.read(), body.id, body)
      if (!result.ok) return sendJson(res, 400, { ok: false, error: result.error })
      store.write(result.roster)
      return sendJson(res, 200, { ...statusPayload(), updated: result.provider.id })
    }

    if (pathname === '/api/providers/remove') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      const body = await readJson(req)
      const result = removeProvider(store.read(), body.id)
      if (!result.ok) return sendJson(res, 400, { ok: false, error: result.error })
      store.write(result.roster)
      return sendJson(res, 200, { ...statusPayload(), removed: body.id })
    }

    if (pathname === '/api/harness/run') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      const body = await readJson(req)
      const roster = store.read()
      const provider = roster.find((item) => item.id === body.targetId) || roster.find((item) => item.key) || roster[0]
      if (!provider) return sendJson(res, 400, { ok: false, error: '没有可用的座位' })
      const model = (typeof body.model === 'string' && body.model.trim()) || provider.model
      if (!/^deepseek/i.test(model)) {
        return sendJson(res, 400, { ok: false, error: '本步骤只支持 DeepSeek 系模型（多模型映射留到第二步）' })
      }
      if (!provider.key) return sendJson(res, 400, { ok: false, error: `座位「${provider.label}」还没有 API Key` })
      const task = typeof body.task === 'string' ? body.task.trim() : ''
      if (!task) return sendJson(res, 400, { ok: false, error: '缺少 task' })
      const cwd = mkdtempSync(join(tmpdir(), 'ai-roundtable-workspace-'))
      const result = await runHarnessAgent({
        task,
        cwd,
        model,
        apiKey: provider.key,
        permissionMode: body.permissionMode === 'danger-full-access' ? 'danger-full-access' : 'workspace-write',
      })
      return sendJson(res, 200, result)
    }

    if (pathname === '/api/models') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      const body = await readJson(req)
      const roster = store.read()
      const provider = body.id ? roster.find((seat) => seat.id === body.id) : null
      const endpoint = (typeof body.endpoint === 'string' && body.endpoint.trim()) || (provider ? provider.endpoint : '')
      if (!endpoint) return sendJson(res, 400, { ok: false, error: '缺少接口地址' })
      let url
      try {
        url = new URL(endpoint)
      } catch {
        return sendJson(res, 400, { ok: false, error: '接口地址不是合法的 URL' })
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return sendJson(res, 400, { ok: false, error: '接口地址要以 http:// 或 https:// 开头' })
      }
      // A key typed into the field wins over the saved one, so a seat can be
      // checked before it is saved.
      const typedKey = typeof body.key === 'string' ? body.key.trim() : ''
      const key = typedKey || (provider ? provider.key : '')
      const result = await fetchModels({ endpoint, key, timeoutMs: 20_000, fetchImpl })
      if (result.ok && provider && Object.keys(result.capacities || {}).length) {
        const merged = mergeModelCapacities(store.read(), provider.id, result.capacities)
        if (merged.ok) store.write(merged.roster)
      }
      return sendJson(res, result.ok ? 200 : 502, result)
    }

    if (pathname === '/api/extract') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      const body = await readJson(req)
      const name = typeof body.name === 'string' ? body.name.slice(0, 200) : ''
      const data = typeof body.data === 'string' ? body.data : ''
      if (!name || !data) return sendJson(res, 400, { ok: false, error: '缺少文件名或文件内容' })
      const buffer = Buffer.from(data, 'base64')
      if (!buffer.length) return sendJson(res, 400, { ok: false, error: '文件是空的' })
      if (buffer.length > MAX_UPLOAD_BYTES) {
        return sendJson(res, 413, { ok: false, error: `文件超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB` })
      }
      try {
        const extracted = extractText({ name, data: buffer })
        const clipped = clipText(extracted.text)
        return sendJson(res, 200, {
          ok: true,
          name,
          kind: extracted.kind,
          chars: clipped.text.length,
          truncated: clipped.truncated,
          text: clipped.text,
        })
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: String((error && error.message) || error) })
      }
    }

    if (pathname === '/api/runs/abort') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      let body
      try {
        body = await readJson(req)
      } catch (error) {
        const message = String((error && error.message) || error)
        const statusCode = message === '请求体过大'
          ? 413
          : error instanceof SyntaxError || message === '请求体必须是对象' ? 400 : 500
        return sendJson(res, statusCode, {
          ok: false,
          error: error instanceof SyntaxError ? '请求体不是合法的 JSON' : message,
        })
      }
      const runId = typeof body.runId === 'string' ? body.runId.trim() : ''
      if (!runId) return sendJson(res, 400, { ok: false, error: '缺少 runId' })
      const controller = activeRuns.get(runId)
      if (!controller) return sendJson(res, 404, { ok: false, error: '找不到正在运行的任务（可能已结束）', runId })
      if (!controller.signal.aborted) {
        try {
          controller.abort()
        } catch {
          /* already aborted */
        }
      }
      return sendJson(res, 200, { ok: true, stopped: true, runId })
    }

    if (pathname === '/api/runs/status') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      }
      const url = new URL(req.url || '/', 'http://localhost')
      const runId = String(url.searchParams.get('runId') || '').trim()
      if (!runId) return sendJson(res, 400, { ok: false, error: '缺少 runId' })
      return sendJson(res, 200, {
        ok: true,
        runId,
        active: activeRuns.has(runId),
        checkpoint: readRun(runId),
      })
    }

    if (pathname === '/api/ask/stream') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      const body = await readJson(req)

      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.write(': open\n\n')

      // One AbortController per stream. POST /api/runs/abort aborts it by runId;
      // request/response close events abort it when the client goes away so
      // upstream model calls and the project/debate engines stop promptly.
      const runController = new AbortController()
      const requestSignal = runController.signal
      let runId = ''
      let registered = false
      let closed = false
      let finished = false
      let runStopped = false
      let latestRun = null

      const onClientGone = () => {
        closed = true
        if (!finished && !requestSignal.aborted) {
          try {
            runController.abort()
          } catch {
            /* already aborted */
          }
        }
      }
      const onResClose = () => {
        if (!res.writableEnded) onClientGone()
        else closed = true
      }
      req.once('aborted', onClientGone)
      res.once('close', onResClose)

      const emit = (event) => {
        if (event && event.stopped === true) runStopped = true
        if (closed) return
        try {
          res.write(`data: ${JSON.stringify(event)}\n\n`)
        } catch {
          closed = true
          if (!requestSignal.aborted) {
            try {
              runController.abort()
            } catch {
              /* already aborted */
            }
          }
        }
      }

      const registerRun = (id) => {
        // A resumed runId normally has no live entry (the awaiting-user stream
        // already ended). If a double submit races, stop the older stream rather
        // than orphaning its controller outside activeRuns.
        const previous = activeRuns.get(id)
        if (previous && previous !== runController && !previous.signal.aborted) {
          try {
            previous.abort()
          } catch {
            /* already aborted */
          }
        }
        runId = id
        activeRuns.set(id, runController)
        registered = true
      }

      try {
        const harness = prepareHarness(body.harnessBridge, fetchImpl)
        const projectRequest = {
          rounds: body.rounds,
          question: body.question,
          images: body.images,
          messages: body.messages,
          targets: body.targets,
          roster: store.read(),
          cards: body.cards,
          leadId: body.leadId,
          summary: body.summary,
          memories: body.memories,
          workspace: typeof body.workspace === 'string' ? body.workspace : '',
          clarifyAnswers: body.clarifyAnswers && typeof body.clarifyAnswers === 'object' ? body.clarifyAnswers : null,
          timeoutMs,
          fetchImpl,
          emit,
          harness,
          signal: requestSignal,
        }
        if (body.architecture === 'project') {
          let resumeDoc = null
          if (body.resumeRunId) {
            resumeDoc = readRun(body.resumeRunId)
            if (!resumeDoc) {
              emit({ type: 'failed', error: '找不到这次运行的检查点（可能已被清理）' })
              emit({
                type: 'project-direct',
                leadId: projectRequest.leadId,
                text: '',
                ok: false,
                error: '找不到这次运行的检查点',
                usage: null,
              })
            }
          }
          if (!body.resumeRunId || resumeDoc) {
            const currentRunId = resumeDoc ? resumeDoc.runId : newRunId()
            const baseRun = {
              runId: currentRunId,
              createdAt: resumeDoc ? resumeDoc.createdAt : Date.now(),
              updatedAt: Date.now(),
              status: 'running',
              architecture: 'project',
              question: resumeDoc ? (resumeDoc.question || body.question || '') : (body.question || ''),
              leadId: body.leadId || (resumeDoc && resumeDoc.leadId) || '',
              tasks: resumeDoc ? resumeDoc.tasks || [] : [],
              results: resumeDoc ? resumeDoc.results || {} : {},
              phase: resumeDoc ? resumeDoc.phase || 'planning' : 'planning',
              final: resumeDoc ? resumeDoc.final || null : null,
              planUsage: resumeDoc ? resumeDoc.planUsage || null : null,
              verifyUsage: resumeDoc ? resumeDoc.verifyUsage || [] : [],
              verifyRounds: resumeDoc ? resumeDoc.verifyRounds || 0 : 0,
              reworks: resumeDoc ? resumeDoc.reworks || 0 : 0,
              gate: resumeDoc ? resumeDoc.gate || null : null,
              workspace: (typeof projectRequest.workspace === 'string' && projectRequest.workspace)
                || (resumeDoc && typeof resumeDoc.workspace === 'string' ? resumeDoc.workspace : ''),
            }
            writeRun(baseRun)
            latestRun = baseRun
            // Register before announcing run-start: a client may POST
            // /api/runs/abort the moment it receives the id.
            registerRun(currentRunId)
            emit({ type: 'run-start', runId: currentRunId, resumed: Boolean(resumeDoc) })
            try {
              const outcome = await runProjectStreamImpl({
                ...projectRequest,
                question: baseRun.question,
                resume: resumeDoc,
                signal: requestSignal,
                onCheckpoint: (snapshot) => {
                  latestRun = {
                    ...latestRun,
                    ...snapshot,
                    status: snapshot.phase === 'awaiting-user' ? 'awaiting-user' : 'running',
                    updatedAt: Date.now(),
                  }
                  writeRun(latestRun)
                },
              })
              const awaiting = Boolean(outcome && outcome.awaitingUser)
              const stopped = !awaiting && (runStopped || requestSignal.aborted)
              latestRun = {
                ...latestRun,
                status: stopped ? 'stopped' : awaiting ? 'awaiting-user' : 'done',
                phase: stopped ? 'done' : awaiting ? 'awaiting-user' : 'done',
                gate: awaiting ? latestRun.gate : null,
                ...(stopped ? { stopped: true } : {}),
                updatedAt: Date.now(),
              }
              writeRun(latestRun)
            } catch (error) {
              if (runStopped || requestSignal.aborted) {
                // A stop that raced with an error is still a user stop, not a
                // failure: record it as stopped and synthesize no failure events.
                latestRun = { ...latestRun, status: 'stopped', phase: 'done', stopped: true, updatedAt: Date.now() }
                writeRun(latestRun)
              } else {
                // 任何意外都不能让这一轮“没有答案”：补一个明确的失败结局。
                const message = String((error && error.message) || error)
                emit({ type: 'failed', error: message })
                emit({
                  type: 'project-direct',
                  leadId: projectRequest.leadId,
                  text: '',
                  ok: false,
                  error: message,
                  usage: null,
                })
                writeRun({ ...latestRun, status: 'failed', error: message, updatedAt: Date.now() })
              }
            }
          }
        } else {
          // peer/debate has no checkpoint runId of its own: mint one and tell the
          // client up front so the stop button can abort this stream.
          const currentRunId = newRunId()
          registerRun(currentRunId)
          emit({ type: 'run-start', runId: currentRunId })
          try {
            await runDebateStreamImpl({
              rounds: body.rounds,
              question: body.question,
              images: body.images,
              messages: body.messages,
              targets: body.targets,
              roster: store.read(),
              cards: body.cards,
              autoSkills: pickSkills(body.question),
              summary: body.summary,
              memories: body.memories,
              mode: 'sequential',
              answerStyle: 'concise',
              hostId: typeof body.hostId === 'string' ? body.hostId : '',
              timeoutMs,
              fetchImpl,
              emit,
              harness,
              signal: requestSignal,
            })
          } catch (error) {
            // Never write JSON into an SSE stream that already sent its headers.
            if (!runStopped && !requestSignal.aborted) {
              emit({ type: 'failed', error: String((error && error.message) || error) })
            }
          }
        }
      } finally {
        finished = true
        if (registered && activeRuns.get(runId) === runController) activeRuns.delete(runId)
        req.removeListener('aborted', onClientGone)
        res.removeListener('close', onResClose)
      }
      if (!closed) res.end()
      return
    }

    if (pathname === '/api/memories') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      const body = await readJson(req)
      const roster = store.read()
      const provider = roster.find((item) => item.id === body.targetId) || roster[0]
      if (!provider) return sendJson(res, 400, { ok: false, error: '没有可用的座位' })
      const existing = Array.isArray(body.existing) ? body.existing.map((item) => String(item).slice(0, 200)).filter(Boolean).slice(0, 20) : []
      const text = typeof body.text === 'string' ? body.text.slice(0, 8_000) : ''
      const question = typeof body.question === 'string' ? body.question.slice(0, 2_000) : ''
      if (!text.trim() && !question.trim()) return sendJson(res, 400, { ok: false, error: '没有可提炼的内容' })
      const result = await callProvider(provider, {
        messages: [
          {
            role: 'system',
            content: '你是长期记忆提炼助手。从对话里提炼值得长期记住的内容：事实、数字、已做决定、用户偏好、约束。每条一行、≤ 80 字、最多 5 条；重复的不要写；没有值得记的就只输出「无」。',
          },
          {
            role: 'user',
            content: [
              existing.length ? `已有记忆：\n${existing.join('\n')}` : '',
              question ? `用户这一轮的问题：\n${question}` : '',
              `对话内容：\n${text}`,
            ].filter(Boolean).join('\n\n'),
          },
        ],
        timeoutMs,
        fetchImpl,
      })
      if (!result.ok) return sendJson(res, 400, { ok: false, error: result.error || '提炼失败' })
      const lines = String(result.text || '')
        .split(/\r?\n/)
        .map((line) => line.trim().replace(/^[-*\d.、\s]+/, ''))
        .filter((line) => line && !/^(无|none)$/i.test(line))
        .slice(0, 5)
        .map((line) => line.slice(0, 200))
      return sendJson(res, 200, { ok: true, memories: lines })
    }

    if (pathname === '/api/summarize') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      const body = await readJson(req)
      const roster = store.read()
      const provider = roster.find((item) => item.id === body.targetId) || roster[0]
      if (!provider) return sendJson(res, 400, { ok: false, error: '没有可用的座位' })
      const previous = typeof body.summary === 'string' ? body.summary.slice(0, 8_000) : ''
      const text = typeof body.text === 'string' ? body.text.slice(0, 12_000) : ''
      if (!text.trim()) return sendJson(res, 400, { ok: false, error: '没有需要摘要的内容' })
      const result = await callProvider(provider, {
        messages: [
          {
            role: 'system',
            content: '你是对话摘要助手。把给出的旧对话压缩成一段中文摘要，保留：关键结论、已做决定、待办、未解决问题、重要数字与事实、用户偏好。不要编造，不要展开细节，输出 300–600 字的摘要正文。',
          },
          {
            role: 'user',
            content: [
              previous ? `已有摘要：\n${previous}` : '',
              `需要并入摘要的旧对话：\n${text}`,
              '请输出合并后的完整摘要。',
            ].filter(Boolean).join('\n\n'),
          },
        ],
        timeoutMs,
        fetchImpl,
      })
      if (!result.ok) return sendJson(res, 400, { ok: false, error: result.error || '摘要失败' })
      return sendJson(res, 200, { ok: true, summary: String(result.text || '').trim().slice(0, 4_000) })
    }

    if (pathname === '/api/title') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      let body
      try {
        body = await readJson(req)
      } catch (error) {
        const message = String((error && error.message) || error)
        const statusCode = message === '请求体过大'
          ? 413
          : error instanceof SyntaxError || message === '请求体必须是对象' ? 400 : 500
        return sendJson(res, statusCode, {
          ok: false,
          error: error instanceof SyntaxError ? '请求体不是合法的 JSON' : message,
        })
      }
      const result = await generateTitle({
        roster: store.read(),
        targetId: typeof body.targetId === 'string' ? body.targetId : '',
        question: typeof body.question === 'string' ? body.question : '',
        answer: typeof body.answer === 'string' ? body.answer : '',
        fetchImpl,
      })
      if (!result.ok) return sendJson(res, result.status || 502, { ok: false, error: result.error })
      return sendJson(res, 200, { ok: true, title: result.title })
    }

    if (pathname === '/api/ask') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      const body = await readJson(req)
      const harness = prepareHarness(body.harnessBridge, fetchImpl)
      const result = await ask({
        rounds: body.rounds,
        question: body.question,
        images: body.images,
        messages: body.messages,
        targets: body.targets,
        roster: store.read(),
        cards: body.cards,
        autoSkills: pickSkills(body.question),
        summary: body.summary,
        memories: body.memories,
        mode: body.mode,
        answerStyle: body.answerStyle,
        timeoutMs,
        fetchImpl,
        harness,
      })
      return sendJson(res, result.ok ? 200 : 400, result)
    }

    return sendJson(res, 404, { ok: false, error: 'not found' })
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    const pathname = url.pathname
    // Native panel (DSH page origin) talks to this loopback server directly.
    // Allow only local HTTP origins; never reflect arbitrary web origins.
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : ''
    if (/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'content-type')
      if (req.method === 'OPTIONS') {
        res.writeHead(204)
        res.end()
        return
      }
    }
    const work = pathname.startsWith('/api/') ? route(req, res, pathname) : serveStatic(req, res, pathname)
    work.catch((error) => {
      const statusCode = error && error.message === '请求体过大' ? 413 : error instanceof SyntaxError ? 400 : 500
      sendJson(res, statusCode, { ok: false, error: String((error && error.message) || error) })
    })
  })

  return {
    server,
    store,
    publicDir,
    dataDir,
    start(port = DEFAULT_PORT, host = '127.0.0.1') {
      return new Promise((resolveStart, rejectStart) => {
        server.once('error', rejectStart)
        server.listen(port, host, () => {
          server.removeListener('error', rejectStart)
          const address = server.address()
          const actualPort = typeof address === 'object' && address ? address.port : port
          resolveStart({ port: actualPort, url: `http://${host}:${actualPort}` })
        })
      })
    },
    close() {
      return new Promise((resolveClose) => server.close(() => resolveClose()))
    },
  }
}

/* ------------------------------------------------------------------- CLI */

function parsePort(argv) {
  const index = argv.indexOf('--port')
  if (index >= 0 && argv[index + 1]) {
    const port = Number(argv[index + 1])
    if (Number.isInteger(port) && port >= 0 && port < 65536) return port
  }
  return DEFAULT_PORT
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isMain) {
  const port = parsePort(process.argv.slice(2))
  const app = createApp()
  app.start(port).then(({ url }) => {
    console.log(`[AI圆桌] 打开 ${url}`)
    console.log(`[AI圆桌] 配置写在 ${app.store.file}`)
  }).catch((error) => {
    console.error(`[AI圆桌] 启动失败：${error.message}`)
    process.exitCode = 1
  })
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      app.close().finally(() => process.exit(0))
    })
  }
}
