// A tiny OpenAI-compatible mock used by the plugin's manual smoke tests.
// It answers both /v1/models and /v1/chat/completions (plain JSON, which the
// roundtable also accepts when a provider ignores `stream: true`).

import { createServer } from 'node:http'

const port = Number(process.argv[2] || 4488)

const server = createServer((req, res) => {
  if (req.method === 'GET' && /\/models\/?$/.test(req.url || '')) {
    const body = JSON.stringify({
      object: 'list',
      data: [{ id: 'mock-model-1' }, { id: 'mock-model-2' }],
    })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(body)
    return
  }
  if (req.method === 'POST' && /\/chat\/completions\/?$/.test(req.url || '')) {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      let body = {}
      try {
        body = JSON.parse(raw)
      } catch {
        body = {}
      }
      const prompt = Array.isArray(body.messages)
        ? body.messages.map((message) => String(message.content || '')).join('\n')
        : ''
      const answer = prompt.includes('先判断复杂度')
        ? JSON.stringify({ mode: 'direct', answer: '这是 mock 主管的直接回答。' })
        : `这是 mock 回答（模型 ${body.model || 'unknown'}）。`
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        id: 'mock-chatcmpl',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      }))
    })
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: { message: 'not found' } }))
})

server.listen(port, '127.0.0.1', () => {
  console.log(`[mock-openai] listening on http://127.0.0.1:${port}/v1`)
})
