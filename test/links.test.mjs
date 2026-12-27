import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  collectDeliverableFiles,
  collectFileHints,
  collectSessionLinks,
  fileUrlToPath,
  previewKindForName,
  resolveFileTarget,
  resolveLinkTarget,
  tokenizeInline,
} from '../app/public/links.js'

const WORKSPACE = 'C:\\Users\\Administrator\\.dsh\\profiles\\desktop'
const SESSION_ID = 's_mxr09tnto31ff2'
const SESSION = `${WORKSPACE}\\roundtable\\${SESSION_ID}`
const ROOTS = { workspace: WORKSPACE, sessionWorkspace: SESSION, sessionId: SESSION_ID }

const linksOf = (text) => tokenizeInline(text).filter((token) => token.type === 'link')

describe('fileUrlToPath', () => {
  it('converts Windows file URLs and decodes percent escapes', () => {
    assert.equal(
      fileUrlToPath('file:///C:/Users/Administrator/Desktop/%E6%8A%A5%E5%91%8A.html'),
      'C:/Users/Administrator/Desktop/报告.html',
    )
  })
  it('keeps UNC prefixes', () => {
    assert.equal(fileUrlToPath('file://server/share/a.txt'), '\\\\server\\share\\a.txt')
  })
})

describe('resolveFileTarget', () => {
  it('maps the historical absolute artifact path into session scope', () => {
    const resolved = resolveFileTarget(
      'C:\\Users\\Administrator\\.dsh\\profiles\\desktop\\roundtable\\s_mxr09tnto31ff2\\baijiu_revenue_2015_2025.html',
      ROOTS,
    )
    assert.equal(resolved.ok, true)
    assert.equal(resolved.scope, 'session')
    assert.equal(resolved.path, 'baijiu_revenue_2015_2025.html')
    assert.equal(resolved.absolute, `${SESSION}\\baijiu_revenue_2015_2025.html`)
  })

  it('maps an absolute workspace path into root scope', () => {
    const resolved = resolveFileTarget(
      'C:\\Users\\Administrator\\.dsh\\profiles\\desktop\\godot_bridge_demo\\README.md',
      ROOTS,
    )
    assert.equal(resolved.ok, true)
    assert.equal(resolved.scope, 'root')
    assert.equal(resolved.path, 'godot_bridge_demo/README.md')
  })

  it('defaults relative paths to the session scope', () => {
    const resolved = resolveFileTarget('reports/summary.xlsx', ROOTS)
    assert.equal(resolved.ok, true)
    assert.equal(resolved.scope, 'session')
    assert.equal(resolved.path, 'reports/summary.xlsx')
    assert.equal(resolved.absolute, `${SESSION}\\reports\\summary.xlsx`)
  })

  it('accepts file:/// URLs', () => {
    const resolved = resolveFileTarget(`file:///C:/Users/Administrator/.dsh/profiles/desktop/roundtable/${SESSION_ID}/data/a.csv`, ROOTS)
    assert.equal(resolved.ok, true)
    assert.equal(resolved.scope, 'session')
    assert.equal(resolved.path, 'data/a.csv')
  })

  it('matches case-insensitively on Windows roots', () => {
    const resolved = resolveFileTarget(
      'c:\\users\\administrator\\.dsh\\profiles\\desktop\\ROUNDTABLE\\s_mxr09tnto31ff2\\baijiu_revenue_2015_2025.xlsx',
      ROOTS,
    )
    assert.equal(resolved.ok, true)
    assert.equal(resolved.scope, 'session')
    assert.equal(resolved.path, 'baijiu_revenue_2015_2025.xlsx')
  })

  it('resolves paths with an ellipsis in the middle', () => {
    const resolved = resolveFileTarget(
      'C:\\Users\\Administrator\\...\\s_mxr09tnto31ff2\\baijiu_revenue_2015_2025.html',
      ROOTS,
    )
    assert.equal(resolved.ok, true)
    assert.equal(resolved.scope, 'session')
    assert.equal(resolved.path, 'baijiu_revenue_2015_2025.html')
    assert.equal(resolved.hadEllipsis, true)
  })

  it('resolves aliased paths with an ellipsis and root tail', () => {
    const resolved = resolveFileTarget(
      'C:\\Users\\Administrator\\.dsh\\...\\roundtable\\s_mxr09tnto31ff2\\data\\result.csv',
      ROOTS,
    )
    assert.equal(resolved.ok, true)
    assert.equal(resolved.scope, 'session')
    assert.equal(resolved.path, 'data/result.csv')
  })

  it('resolves leading-ellipsis workspace tails under the session when possible', () => {
    const resolved = resolveFileTarget('...\\baijiu_revenue_2015_2025.xlsx', ROOTS)
    assert.equal(resolved.ok, true)
    assert.equal(resolved.scope, 'session')
    assert.equal(resolved.path, 'baijiu_revenue_2015_2025.xlsx')
  })

  it('supports unicode ellipsis', () => {
    const resolved = resolveFileTarget('C:\\Users\\Administrator\\…\\s_mxr09tnto31ff2\\chart.png', ROOTS)
    assert.equal(resolved.ok, true)
    assert.equal(resolved.scope, 'session')
    assert.equal(resolved.path, 'chart.png')
  })

  it('reports paths outside the known roots instead of silently dropping them', () => {
    const resolved = resolveFileTarget('C:\\Windows\\System32\\drivers\\etc\\hosts', ROOTS)
    assert.equal(resolved.ok, false)
    assert.equal(resolved.kind, 'file')
    assert.match(resolved.error, /不在当前会话或工作区内/u)
  })

  it('rejects relative traversal outside the session', () => {
    const resolved = resolveFileTarget('..\\..\\secrets.txt', ROOTS)
    assert.equal(resolved.ok, false)
    assert.match(resolved.error, /不能越出/u)
  })

  it('treats a directory path as a directory-like result', () => {
    const resolved = resolveFileTarget(`${SESSION}\\data`, ROOTS)
    assert.equal(resolved.ok, true)
    assert.equal(resolved.scope, 'session')
    assert.equal(resolved.path, 'data')
  })

  it('resolves a bare final filename through a unique accepted-task path hint', () => {
    const hints = collectFileHints([
      '交付 output/服装出口与国内服装市场_2015-2025.pptx',
      '写入 outline/storyline.md',
      'a/report.pptx 和 b/report.pptx',
    ], ROOTS)
    assert.equal(hints['服装出口与国内服装市场_2015-2025.pptx'], 'output/服装出口与国内服装市场_2015-2025.pptx')
    assert.equal(hints['storyline.md'], 'outline/storyline.md')
    assert.equal(hints['report.pptx'], undefined, 'ambiguous basenames must not hint')

    const resolved = resolveFileTarget('服装出口与国内服装市场_2015-2025.pptx', { ...ROOTS, fileHints: hints })
    assert.equal(resolved.path, 'output/服装出口与国内服装市场_2015-2025.pptx')
    assert.equal(resolved.hinted, true)
  })
})

describe('tokenizeInline', () => {
  it('keeps bold and ordinary inline code', () => {
    const tokens = tokenizeInline('**重点** 和 `const x = 1` 结束')
    assert.equal(tokens[0].type, 'bold')
    assert.equal(tokens[0].children[0].text, '重点')
    assert.ok(tokens.some((token) => token.type === 'code' && token.text === 'const x = 1'))
    assert.equal(tokens.filter((token) => token.type === 'link').length, 0)
  })

  it('turns Markdown links into link tokens and keeps the label', () => {
    const [link] = linksOf('下载 [白酒报告](baijiu_revenue_2015_2025.html) 即可')
    assert.equal(link.kind, 'file')
    assert.equal(link.label, '白酒报告')
    assert.equal(link.target, 'baijiu_revenue_2015_2025.html')
    assert.equal(link.source, 'markdown')
  })

  it('renders markdown image targets as file links', () => {
    const [link] = linksOf('![趋势图](charts/trend.png)')
    assert.equal(link.kind, 'file')
    assert.equal(link.target, 'charts/trend.png')
    assert.equal(link.label, '趋势图')
  })

  it('treats explicit markdown file links even without an extension', () => {
    const [plain] = linksOf('见 [说明](docs/readme)')
    assert.equal(plain.kind, 'file')
    assert.equal(plain.target, 'docs/readme')
    const [spaced] = linksOf('见 [报告](my report.html)')
    assert.equal(spaced.kind, 'file')
    assert.equal(spaced.target, 'my report.html')
  })

  it('finds bare URLs and trims sentence punctuation and unbalanced parens', () => {
    const links = linksOf('详见 https://example.com/a/b_(c)，以及 (https://example.com/x).')
    assert.deepEqual(links.map((link) => link.target), [
      'https://example.com/a/b_(c)',
      'https://example.com/x',
    ])
  })

  it('finds file:/// URLs', () => {
    const [link] = linksOf('打开 file:///C:/Users/Administrator/Desktop/a.html 看看')
    assert.equal(link.kind, 'file')
    assert.equal(link.target, 'file:///C:/Users/Administrator/Desktop/a.html')
  })

  it('finds bare Windows absolute paths', () => {
    const [link] = linksOf('报告在 C:\\Users\\Administrator\\.dsh\\profiles\\desktop\\roundtable\\s_mxr09tnto31ff2\\baijiu_revenue_2015_2025.html 里。')
    assert.equal(link.kind, 'file')
    assert.equal(link.target, 'C:\\Users\\Administrator\\.dsh\\profiles\\desktop\\roundtable\\s_mxr09tnto31ff2\\baijiu_revenue_2015_2025.html')
  })

  it('finds elided Windows paths', () => {
    const [link] = linksOf('历史产物 C:\\Users\\Administrator\\...\\s_mxr09tnto31ff2\\baijiu_revenue_2015_2025.xlsx')
    assert.equal(link.kind, 'file')
    assert.match(link.target, /\.\.\./u)
  })

  it('finds bare filenames with known output extensions', () => {
    const links = linksOf('产物：baijiu_revenue_2015_2025.html 和 baijiu_revenue_2015_2025.xlsx')
    assert.deepEqual(links.map((link) => link.target), ['baijiu_revenue_2015_2025.html', 'baijiu_revenue_2015_2025.xlsx'])
  })

  it('does not linkify tech names such as Node.js', () => {
    assert.equal(linksOf('用 Node.js 和 Vue.js 生成').length, 0)
  })

  it('does not linkify ratios or dates', () => {
    assert.equal(linksOf('2025/01/01 的 TCP/IP 和 和/或 写法').length, 0)
  })

  it('finds relative paths with separators', () => {
    const links = linksOf('源码在 src/server.js，文档在 docs/')
    assert.deepEqual(links.map((link) => link.target), ['src/server.js', 'docs/'])
  })

  it('does not turn prose slashes into POSIX file links', () => {
    const links = linksOf('无乱码/溢出/重叠要求已按脚本处理；另见 /home/user/report.pdf')
    assert.deepEqual(links.map((link) => link.target), ['/home/user/report.pdf'])
  })

  it('turns backticked paths into clickable code links', () => {
    const tokens = tokenizeInline('见 `C:\\Users\\Administrator\\Desktop\\多智能体开发\\README.md` 与 `data/result.csv`')
    const links = tokens.filter((token) => token.type === 'link')
    assert.equal(links.length, 2)
    assert.ok(links.every((link) => link.source === 'code' && link.kind === 'file'))
    assert.equal(links[0].label, 'C:\\Users\\Administrator\\Desktop\\多智能体开发\\README.md')
  })

  it('keeps non-path inline code as code', () => {
    const tokens = tokenizeInline('值 `a + b` 和 `https://example.com`')
    assert.ok(tokens.some((token) => token.type === 'code' && token.text === 'a + b'))
    assert.ok(tokens.some((token) => token.type === 'link' && token.kind === 'url'))
  })

  it('keeps links inside bold text clickable', () => {
    const tokens = tokenizeInline('**下载 [报告](report.pdf) 查看**')
    assert.equal(tokens[0].type, 'bold')
    const links = tokens[0].children.filter((token) => token.type === 'link')
    assert.equal(links.length, 1)
    assert.equal(links[0].target, 'report.pdf')
  })

  it('does not turn unsafe schemes or anchors into links', () => {
    assert.equal(linksOf('[点我](javascript:alert(1))').length, 0)
    assert.equal(linksOf('[章节](#section)').length, 0)
    assert.equal(linksOf('[邮件](mailto:a@b.com)').length, 0)
  })

  it('supports angle-bracket autolinks', () => {
    const [link] = linksOf('参考 <https://example.com/docs> 页面')
    assert.equal(link.kind, 'url')
    assert.equal(link.target, 'https://example.com/docs')
  })
})

describe('resolveLinkTarget', () => {
  it('classifies URLs and file targets', () => {
    assert.deepEqual(resolveLinkTarget('https://example.com/x', ROOTS), {
      kind: 'url', ok: true, raw: 'https://example.com/x', url: 'https://example.com/x',
    })
    const file = resolveLinkTarget('baijiu_revenue_2015_2025.html', ROOTS)
    assert.equal(file.kind, 'file')
    assert.equal(file.scope, 'session')
    assert.equal(file.path, 'baijiu_revenue_2015_2025.html')
  })
  it('ignores unsupported schemes', () => {
    assert.equal(resolveLinkTarget('mailto:a@b.com', ROOTS).kind, 'unknown')
  })
})

describe('collectSessionLinks', () => {
  const rounds = [
    {
      content: '帮我做白酒营收分析，参考 https://example.com/data',
      answers: [{ label: '分析师', text: '已生成 [白酒 HTML](baijiu_revenue_2015_2025.html) 和 xlsx。' }],
      project: {
        tasks: [{ workerLabel: '工程师', text: '写入 `C:\\Users\\Administrator\\.dsh\\profiles\\desktop\\roundtable\\s_mxr09tnto31ff2\\baijiu_revenue_2015_2025.xlsx`，另外看 https://example.com/data' }],
        final: { text: '产物：**baijiu_revenue_2015_2025.html** 与 `baijiu_revenue_2015_2025.xlsx`' },
      },
    },
  ]

  it('collects links from answers, tasks and final, deduping by resolved target', () => {
    const links = collectSessionLinks(rounds, ROOTS)
    const files = links.filter((link) => link.kind === 'file').map((link) => link.resolved.path)
    assert.deepEqual(files, ['baijiu_revenue_2015_2025.html', 'baijiu_revenue_2015_2025.xlsx'])
    assert.equal(links.filter((link) => link.kind === 'url').length, 1)
    assert.ok(links.every((link) => link.roundIndex === 0 && link.ok === true))
  })

  it('keeps unresolved file links so the UI can show an error instead of hiding them', () => {
    const links = collectSessionLinks([{ content: '看 C:\\Windows\\win.ini' }], ROOTS)
    assert.equal(links.length, 1)
    assert.equal(links[0].ok, false)
    assert.equal(links[0].kind, 'file')
  })

  it('returns newest rounds first', () => {
    const links = collectSessionLinks([
      { content: '第一轮 a.html' },
      { content: '第二轮 b.html' },
    ], ROOTS)
    assert.deepEqual(links.map((link) => link.resolved.path), ['b.html', 'a.html'])
    assert.deepEqual(links.map((link) => link.roundIndex), [1, 0])
  })

  it('uses hints and ignores paths from failed tasks in the link drawer', () => {
    const rounds = [{
      project: {
        tasks: [
          { workerLabel: '甲', verdict: { pass: false }, text: 'data/bad.xlsx；包内只有 worksheets.xml 和 workbook.xml' },
          { workerLabel: '乙', verdict: { pass: true }, text: '已交付 output/服装报告.pptx' },
        ],
        final: { text: '已交付《服装报告.pptx》' },
      },
    }]
    const links = collectSessionLinks(rounds, {
      ...ROOTS,
      fileHints: { '服装报告.pptx': 'output/服装报告.pptx' },
    })
    assert.deepEqual(links.map((link) => link.resolved.path), ['output/服装报告.pptx'])
  })
})

describe('collectDeliverableFiles', () => {
  it('uses worker task paths instead of a bare filename from the lead final answer', () => {
    const files = collectDeliverableFiles({
      finalText: '已交付《服装出口与国内服装市场_2015-2025.pptx》，配套文案另存为 Markdown。',
      taskTexts: [
        '已写入 outline/storyline.md。',
        '交付 output/服装出口与国内服装市场_2015-2025.pptx；临时脚本在 build/。',
      ],
    }, ROOTS)
    assert.deepEqual(files.map((file) => file.resolved.path), [
      'output/服装出口与国内服装市场_2015-2025.pptx',
      'outline/storyline.md',
    ])
    assert.deepEqual(files.map((file) => file.name), [
      '服装出口与国内服装市场_2015-2025.pptx',
      'storyline.md',
    ])
    assert.equal(files[0].extension, 'pptx')
  })

  it('keeps an explicit final path and dedupes identical task paths', () => {
    const files = collectDeliverableFiles({
      finalText: '下载 [报告](output/report.pptx) 查收。',
      taskTexts: ['output/report.pptx', '报告 output/report.pptx'],
    }, ROOTS)
    assert.deepEqual(files.map((file) => file.resolved.path), ['output/report.pptx'])
    assert.equal(files[0].key, 'session:output/report.pptx')
  })

  it('matches task basenames case-insensitively and drops an ambiguous bare final link', () => {
    const cased = collectDeliverableFiles({
      finalText: '已交付《报告.PPTX》。',
      taskTexts: ['output/报告.pptx'],
    }, ROOTS)
    assert.deepEqual(cased.map((file) => file.resolved.path), ['output/报告.pptx'])

    const ambiguous = collectDeliverableFiles({
      finalText: '见 report.pptx。',
      taskTexts: ['a/report.pptx', 'b/report.pptx'],
    }, ROOTS)
    assert.deepEqual(ambiguous.map((file) => file.resolved.path), ['a/report.pptx', 'b/report.pptx'])
  })
})

describe('previewKindForName', () => {
  it('maps preview families', () => {
    assert.equal(previewKindForName('report.html'), 'html')
    assert.equal(previewKindForName('report.pdf'), 'pdf')
    assert.equal(previewKindForName('report.docx'), 'office')
    assert.equal(previewKindForName('report.xlsx'), 'office')
    assert.equal(previewKindForName('chart.png'), 'image')
    assert.equal(previewKindForName('data.json'), 'other')
    assert.equal(previewKindForName('data.csv'), 'other')
    assert.equal(previewKindForName('page.xhtml'), 'other')
  })
})
