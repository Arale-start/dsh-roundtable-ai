// First-open product tour for the native panel. The storage key is versioned so
// a future tour can be introduced without re-showing this one.
export const ONBOARDING_KEY = 'ai-roundtable:onboarding:v1'

const FAN_CARDS = Object.freeze([
  { name: '主持人', file: 'host.webp', fallbacks: ['host.svg', 'host.jpg'], x: -158, y: 18, rot: -18 },
  { name: '分析师', file: 'accountant.webp', fallbacks: ['accountant.svg', 'accountant.png'], x: -95, y: 7, rot: -11 },
  { name: '挑战者', file: 'challenger.webp', fallbacks: ['challenger.svg', 'challenger.jpg'], x: -32, y: 1, rot: -4 },
  { name: '工程师', file: 'engineer.webp', fallbacks: ['engineer.svg', 'engineer.jpg'], x: 32, y: 1, rot: 4 },
  { name: '研究员', file: 'manager.webp', fallbacks: ['manager.svg', 'manager.jpg'], x: 95, y: 7, rot: 11 },
  { name: '书记官', file: 'court-clerk.webp', fallbacks: ['court-clerk.svg', 'court-clerk.png'], x: 158, y: 18, rot: 18 },
])

export function shouldShowOnboarding(storage) {
  try {
    return storage?.getItem(ONBOARDING_KEY) !== 'done'
  } catch {
    return true
  }
}

export function markOnboardingSeen(storage) {
  try {
    storage?.setItem(ONBOARDING_KEY, 'done')
  } catch {
    /* storage may be unavailable; the in-memory UI still works */
  }
}

export function createOnboardingGuide(React) {
  const h = React.createElement
  const { useEffect, useRef, useState } = React

  function GuideMark() {
    return h('svg', {
      className: 'rtn-guide-mark',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.7,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
    },
      h('circle', { cx: 12, cy: 13, r: 6.6 }),
      h('circle', { cx: 12, cy: 13, r: 2.3 }),
      h('path', { d: 'M12 4.3v2.3M5.1 18l1.8-1.1M18.9 18l-1.8-1.1' }),
      h('circle', { cx: 12, cy: 3.4, r: 1.3, fill: 'currentColor', stroke: 'none' }),
      h('circle', { cx: 4.2, cy: 19, r: 1.3, fill: 'currentColor', stroke: 'none' }),
      h('circle', { cx: 19.8, cy: 19, r: 1.3, fill: 'currentColor', stroke: 'none' }),
    )
  }

  function FlowIcon() {
    return h('svg', {
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.6,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
    },
      h('circle', { cx: 12, cy: 4.5, r: 2 }),
      h('circle', { cx: 5.2, cy: 17.2, r: 2 }),
      h('circle', { cx: 18.8, cy: 17.2, r: 2 }),
      h('path', { d: 'M12 6.5v3.1M10.7 10.2l-4.2 5M13.3 10.2l4.2 5' }),
    )
  }

  function DebateIcon() {
    return h('svg', {
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.6,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
    },
      h('path', { d: 'M4.4 7.1h8.8a2 2 0 0 1 2 2v2.6a2 2 0 0 1-2 2H9.6l-3.1 2.6v-2.6H4.4a2 2 0 0 1-2-2V9.1a2 2 0 0 1 2-2Z' }),
      h('path', { d: 'M19.6 8.6a2 2 0 0 1 2 2v2.2a2 2 0 0 1-2 2h-.3v2.3l-2.7-2.3h-3.9a2 2 0 0 1-2-2v-.4' }),
      h('path', { d: 'M6.2 10h5M6.2 12.3h3.1' }),
    )
  }

  function ArrowIcon() {
    return h('svg', {
      className: 'rtn-guide-arrow',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.8,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
    },
      h('path', { d: 'M5 12h13M13 6.5 18.5 12 13 17.5' }),
    )
  }

  function ModeCard({ tone, eyebrow, title, tag, description, points }) {
    return h('article', { className: `rtn-guide-mode ${tone}` },
      h('div', { className: 'rtn-guide-mode-icon' }, tone === 'is-project' ? h(FlowIcon) : h(DebateIcon)),
      h('div', { className: 'rtn-guide-mode-copy' },
        h('span', { className: 'rtn-guide-mode-eyebrow' }, eyebrow),
        h('div', { className: 'rtn-guide-mode-title-row' },
          h('h3', null, title),
          h('span', { className: 'rtn-guide-mode-tag' }, tag),
        ),
        h('p', null, description),
        h('ul', { className: 'rtn-guide-mode-points' },
          ...points.map((point) => h('li', { key: point }, point)),
        ),
      ),
    )
  }

  function StepDots({ step }) {
    return h('div', { className: 'rtn-guide-dots', 'aria-hidden': true },
      ...Array.from({ length: 3 }, (_, index) => h('span', {
        key: index,
        className: `rtn-guide-dot${index === step ? ' active' : ''}${index < step ? ' done' : ''}`,
      })),
    )
  }

  function OnboardingGuide({ assetBase = '', paused = false, onOpenApi, onOpenCards, onDone }) {
    const [step, setStep] = useState(0)
    const panelRef = useRef(null)

    const close = () => {
      if (typeof onDone === 'function') onDone()
    }

    useEffect(() => {
      if (paused) return
      const node = panelRef.current
      if (node && typeof node.focus === 'function') node.focus({ preventScroll: true })
    }, [step, paused])

    useEffect(() => {
      if (paused) return undefined
      const onKeyDown = (event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        close()
      }
      window.addEventListener('keydown', onKeyDown)
      return () => window.removeEventListener('keydown', onKeyDown)
    }, [onDone, paused])

    let body
    if (step === 0) {
      body = h('div', { className: 'rtn-guide-step rtn-guide-intro' },
        h('div', { className: 'rtn-guide-hero' },
          h('span', { className: 'rtn-guide-kicker' }, 'WELCOME TO ROUNDTABLE AI'),
          h('h2', { id: 'rtn-guide-title' }, '把多个模型，放到同一张圆桌上'),
          h('p', null, '圆桌ai 把不同的 OpenAI 兼容模型放进固定座位。你可以用两种方式让它们协作：'),
        ),
        h('div', { className: 'rtn-guide-modes' },
          h(ModeCard, {
            tone: 'is-project',
            eyebrow: 'PROJECT WORKFLOW',
            title: '普通会话',
            tag: '项目组流程',
            description: '主管拆解任务，成员并行执行，逐项验收，最后汇总交付。适合写方案、做文件，把一件事真正做完。',
            points: ['谁先完成，谁先验收', '成员失败自动改派'],
          }),
          h(ModeCard, {
            tone: 'is-debate',
            eyebrow: 'ROUNDTABLE DEBATE',
            title: '辩论会',
            tag: '多角色轮流发言',
            description: '主持人和成员围绕同一议题依次发言，主持人最后收束结论。适合比较观点、拆解争议、看见盲点。',
            points: ['固定 4 个座位', '主持人最后汇总'],
          }),
        ),
      )
    } else if (step === 1) {
      body = h('div', { className: 'rtn-guide-step rtn-guide-split' },
        h('div', { className: 'rtn-guide-copy' },
          h('span', { className: 'rtn-guide-kicker' }, 'STEP 02 · API SETUP'),
          h('h2', { id: 'rtn-guide-title' }, '先把模型请上桌'),
          h('p', null, '填入接口地址、模型名和 API Key，大模型就能进入圆桌。支持任意 OpenAI 兼容接口。'),
          h('ul', { className: 'rtn-guide-points' },
            h('li', null, '一个座位 = 一个模型 + 一套配置'),
            h('li', null, 'API Key 只保存在本机'),
            h('li', null, '配置好后，随时可以回来修改'),
          ),
        ),
        h('div', { className: 'rtn-guide-api-art', 'aria-hidden': true },
          h('div', { className: 'rtn-guide-api-hub' },
            h('span', null, 'API'),
            h('small', null, 'OpenAI compatible'),
          ),
          h('span', { className: 'rtn-guide-api-chip chip-a' }, h('i', { style: { background: '#6d8bff' } }), 'DeepSeek'),
          h('span', { className: 'rtn-guide-api-chip chip-b' }, h('i', { style: { background: '#54c59a' } }), 'GPT'),
          h('span', { className: 'rtn-guide-api-chip chip-c' }, h('i', { style: { background: '#d3a263' } }), 'Gemini'),
          h('span', { className: 'rtn-guide-api-chip chip-d' }, h('i', { style: { background: '#c486d8' } }), 'Claude'),
          h('div', { className: 'rtn-guide-api-sheet' },
            h('div', { className: 'rtn-guide-api-sheet-head' },
              h('strong', null, 'API 设置'),
              h('span', null, '1 / 17'),
            ),
            h('div', { className: 'rtn-guide-api-row' },
              h('span', null, '接口地址'),
              h('code', null, 'api.example.com/v1'),
            ),
            h('div', { className: 'rtn-guide-api-row' },
              h('span', null, '模型'),
              h('code', null, 'deepseek-flash'),
            ),
            h('div', { className: 'rtn-guide-api-row' },
              h('span', null, 'API Key'),
              h('code', null, '••••••••••••••••'),
            ),
          ),
        ),
      )
    } else {
      body = h('div', { className: 'rtn-guide-step rtn-guide-cards-split' },
        h('div', { className: 'rtn-guide-fan-stage', 'aria-hidden': true },
          h('div', { className: 'rtn-guide-fan' },
            ...FAN_CARDS.map((card, index) => h('div', {
              key: card.file,
              className: 'rtn-guide-fan-card',
              style: {
                '--guide-x': `${card.x}px`,
                '--guide-y': `${card.y}px`,
                '--guide-rot': `${card.rot}deg`,
                '--guide-delay': `${index * 55}ms`,
                zIndex: 20 - Math.abs(index - 2.5),
              },
            },
              h('img', {
                src: `${assetBase}/assets/cards/${card.file}`,
                alt: '',
                draggable: false,
                decoding: 'async',
                onError: (event) => {
                  const img = event.currentTarget
                  if (!img) return
                  const step = Math.max(0, Number(img.dataset.artFallback) || 0)
                  if (step >= card.fallbacks.length) return
                  img.dataset.artFallback = String(step + 1)
                  img.src = `${assetBase}/assets/cards/${card.fallbacks[step]}`
                },
              }),
            )),
          ),
          h('div', { className: 'rtn-guide-fan-caption' },
            ...FAN_CARDS.map((card) => h('span', { key: card.file }, card.name)),
          ),
        ),
        h('div', { className: 'rtn-guide-copy' },
          h('span', { className: 'rtn-guide-kicker' }, 'STEP 03 · MEMBER CARDS'),
          h('h2', { id: 'rtn-guide-title' }, '给每个座位，一张牌'),
          h('p', null, '成员卡可用来给座位成员赋能，可装备 skill 工作流。角色提示词、产出契约和技能，会一起决定它在任务里的表现。'),
          h('div', { className: 'rtn-guide-skill-chips' },
            h('span', null, '角色定位'),
            h('span', null, '产出契约'),
            h('span', null, 'Skill 工作流'),
          ),
          h('p', { className: 'rtn-guide-note' }, '打开成员卡后，可以新建、编辑，也可以先看看预设。'),
        ),
      )
    }

    const actions = []
    if (step > 0) {
      actions.push(h('button', {
        key: 'back',
        type: 'button',
        className: 'rtn-guide-back',
        onClick: () => setStep(step - 1),
      }, '上一步'))
    }
    if (step === 0) {
      actions.push(h('button', {
        key: 'start',
        type: 'button',
        className: 'rtn-guide-btn primary',
        onClick: () => setStep(1),
      }, '开始了解', h(ArrowIcon)))
    } else if (step === 1) {
      actions.push(h('button', {
        key: 'later',
        type: 'button',
        className: 'rtn-guide-btn',
        onClick: () => setStep(2),
      }, '稍后再说'))
      actions.push(h('button', {
        key: 'api',
        type: 'button',
        className: 'rtn-guide-btn primary',
        onClick: () => {
          if (typeof onOpenApi === 'function') onOpenApi()
          else close()
        },
      }, '配置 API', h(ArrowIcon)))
    } else {
      actions.push(h('button', {
        key: 'later',
        type: 'button',
        className: 'rtn-guide-btn',
        onClick: close,
      }, '稍后再说'))
      actions.push(h('button', {
        key: 'cards',
        type: 'button',
        className: 'rtn-guide-btn primary',
        onClick: () => {
          if (typeof onOpenCards === 'function') onOpenCards()
          else close()
        },
      }, '打开成员卡', h(ArrowIcon)))
    }

    return h('div', { className: `rtn-guide${paused ? ' is-paused' : ''}`, role: 'presentation' },
      h('div', { className: 'rtn-guide-backdrop', 'aria-hidden': true }),
      h('section', {
        className: 'rtn-guide-panel',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-hidden': paused ? 'true' : undefined,
        'aria-labelledby': 'rtn-guide-title',
        tabIndex: -1,
        ref: panelRef,
      },
        h('header', { className: 'rtn-guide-head' },
          h('div', { className: 'rtn-guide-brand' },
            h(GuideMark),
            h('span', { className: 'rtn-guide-brand-name' }, '圆桌ai'),
            h('span', { className: 'rtn-guide-brand-sub' }, '新手引导'),
          ),
          h('span', { className: 'rtn-guide-count' }, `0${step + 1} / 03`),
          h('button', {
            type: 'button',
            className: 'rtn-guide-skip',
            onClick: close,
          }, '跳过引导'),
        ),
        h('div', { className: 'rtn-guide-body', key: `step-${step}` }, body),
        h('footer', { className: 'rtn-guide-foot' },
          h(StepDots, { step }),
          h('div', { className: 'rtn-guide-actions' }, ...actions),
        ),
      ),
    )
  }

  return OnboardingGuide
}
