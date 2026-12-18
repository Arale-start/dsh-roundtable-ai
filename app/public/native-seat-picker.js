// Port of the classic debateSeatPicker, used by the native React dialogs so the
// original seat-map interaction and layout can be reused unchanged.

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = value
    else if (key === 'style') Object.assign(node.style, value)
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value)
    else if (key === 'dataset') Object.assign(node.dataset, value)
    else node.setAttribute(key, value === true ? '' : String(value))
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

export function createDebateSeatPicker(seats, options = {}, assetBase = '') {
  const architecture = options.architecture === 'project' ? 'project' : 'peer'
  const hostName = architecture === 'project' ? '主管' : '主持人'
  const memberSlotCount = architecture === 'project' ? 4 : 3
  const cards = Array.isArray(options.cards) ? options.cards : []
  const binding = { ...(options.seatCards && typeof options.seatCards === 'object' ? options.seatCards : {}) }
  const byId = new Map(seats.map((seat) => [seat.id, seat]))
  const validId = (id) => (typeof id === 'string' && byId.has(id) ? id : '')
  let host = validId(options.hostId)
  const members = new Array(memberSlotCount).fill('')
  // Older project sessions may have no explicit lead id; keep their first
  // seated member in the lead seat rather than presenting an empty lead seat.
  if (architecture === 'project' && !host) {
    const first = (Array.isArray(options.selectedIds) ? options.selectedIds : [])
      .map(validId)
      .find(Boolean)
    if (first) host = first
  }
  for (const id of Array.isArray(options.selectedIds) ? options.selectedIds : []) {
    const seatId = validId(id)
    if (!seatId || seatId === host || members.includes(seatId)) continue
    const slot = members.indexOf('')
    if (slot < 0) break
    members[slot] = seatId
  }
  const hostSlot = { type: 'host' }
  const memberSlots = Array.from({ length: memberSlotCount }, (_, index) => ({ type: 'member', index }))
  let pickFor = null
  let bindFor = null
  let panelScroll = null
  const root = el('div', { class: `debate-cinema${architecture === 'project' ? ' project' : ''}` })
  const counter = el('div', { class: 'note member-counter' })
  const names = (slot) => (slot.type === 'host' ? hostName : `成员 ${slot.index + 1}`)
  const occupiedIds = () => [host, ...members].filter(Boolean)
  const cardOf = (seatId) => cards.find((card) => card.id === binding[seatId])
  const selectedInSlot = (slot) => (slot.type === 'host' ? host : members[slot.index])

  function slotOf(seatId) {
    if (!seatId) return null
    if (host === seatId) return hostSlot
    const index = members.indexOf(seatId)
    return index >= 0 ? memberSlots[index] : null
  }

  function sameSlot(left, right) {
    return Boolean(left && right) && left.type === right.type
      && (left.type === 'host' || left.index === right.index)
  }

  function setSlot(slot, seatId) {
    if (slot.type === 'host') host = seatId
    else members[slot.index] = seatId
  }

  function rememberScroll() {
    if (panelScroll !== null) return
    const body = root.closest('.dialog-body')
    if (body) panelScroll = body.scrollTop
  }

  function restoreScroll() {
    if (panelScroll === null) return
    const body = root.closest('.dialog-body')
    if (body) body.scrollTop = panelScroll
    panelScroll = null
  }

  // Replacing an occupied seat with another seated member swaps the two seats.
  // Picking an unseated API member replaces the occupant (the old one sits out).
  function assign(slot, seatId) {
    const from = slotOf(seatId)
    if (from && sameSlot(from, slot)) return
    const currentId = selectedInSlot(slot)
    setSlot(slot, seatId)
    if (from) setSlot(from, currentId || '')
    pickFor = null
    bindFor = null
    paint()
  }

  function clearSlot(slot) {
    if (slot.type === 'host') {
      if (host) delete binding[host]
      host = ''
    } else {
      if (members[slot.index]) delete binding[members[slot.index]]
      members[slot.index] = ''
    }
    pickFor = null
    bindFor = null
    paint()
  }

  function bindPanelFor(seatId) {
    const seat = byId.get(seatId)
    if (!seat) return null
    const current = binding[seat.id]
    return el('div', { class: 'card-bind-panel debate-bind-panel' },
      el('div', { class: 'card-bind-title' }, `「${seat.label}」用哪张成员卡？`),
      cards.length
        ? el('div', { class: 'card-bind-list' },
          ...cards.map((card) => el('button', {
            class: `card-bind-option${card.id === current ? ' active' : ''}`,
            type: 'button',
            onclick: () => {
              binding[seat.id] = card.id
              bindFor = null
              paint()
            },
          },
            el('span', { class: 'card-bind-name' }, card.name),
            card.title ? el('span', { class: 'card-bind-sub' }, card.title) : null,
          )),
        )
        : el('div', { class: 'note' }, '成员卡库还是空的，先去侧边栏「成员卡」里建一张。'),
      current
        ? el('button', {
          class: 'card-bind-clear',
          type: 'button',
          onclick: () => {
            delete binding[seat.id]
            bindFor = null
            paint()
          },
        }, '不绑定')
        : null,
    )
  }

  function pickerPanel() {
    const slot = pickFor
    const currentId = selectedInSlot(slot)
    return el('div', { class: 'debate-pick-panel' },
      el('div', { class: 'debate-panel-title' }, `${names(slot)}座位：选一个 API 成员`),
      el('div', { class: 'debate-pick-list' },
        ...seats.map((seat) => {
          const from = slotOf(seat.id)
          const used = Boolean(from) && !sameSlot(from, slot)
          const current = seat.id === currentId
          return el('button', {
            class: `debate-pick-option${current ? ' current' : ''}`,
            type: 'button',
            title: used ? (currentId ? '点击与当前座位的成员交换' : '点击移到这个空座位') : '',
            onclick: () => {
              if (current) {
                pickFor = null
                paint()
                return
              }
              assign(slot, seat.id)
            },
          },
            el('i', { class: 'dot', style: { background: seat.color || 'var(--accent)' } }),
            el('span', { class: 'debate-pick-name' }, seat.label),
            el('span', { class: 'debate-pick-model' }, seat.model || ''),
            el('span', { class: 'debate-pick-note' },
              current ? '当前' : used ? (currentId ? '已在其他座位 · 点击交换' : '已在其他座位 · 点击移入') : ''),
          )
        }),
      ),
      currentId
        ? el('button', {
          class: 'debate-clear-btn',
          type: 'button',
          onclick: () => clearSlot(slot),
        }, '移出座位')
        : null,
    )
  }

  function slotNode(slot, variant) {
    const seatId = selectedInSlot(slot)
    const seat = seatId ? byId.get(seatId) : null
    const card = seat ? cardOf(seat.id) : null
    const label = names(slot)
    const island = el('button', {
      class: `debate-island${card ? ' has-card' : ''}`,
      type: 'button',
      disabled: !seat,
      title: seat ? `配置 ${seat.label} 的成员卡` : '座位空着：先点座位选成员，再配置成员卡',
      onclick: (event) => {
        event.stopPropagation()
        if (!seat) return
        if (!pickFor && !bindFor) rememberScroll()
        bindFor = bindFor === seat.id ? null : seat.id
        pickFor = null
        paint()
      },
      },
      el('span', { class: 'debate-island-plus' }, '＋'),
    )
    const art = el('button', {
      class: `debate-seat-art ${variant}${seat ? ' occupied' : ' empty'}`,
      type: 'button',
      title: seat ? `${seat.label} · ${seat.model || '未知模型'}（点击更换或移出）` : `点击为${label}座位选择 API 成员`,
      'aria-label': seat ? `${seat.label} 入座` : `${label}座位空缺`,
      onclick: () => {
        if (!pickFor && !bindFor) rememberScroll()
        bindFor = null
        pickFor = pickFor === slot ? null : slot
        paint()
      },
    },
      el('img', {
        class: 'debate-seat-img',
        src: variant === 'host' ? `${assetBase}/assets/debate-host.svg` : `${assetBase}/assets/debate-seat.svg`,
        alt: '',
        draggable: 'false',
      }),
      seat ? el('span', { class: 'debate-seat-label' }, seat.label) : null,
    )
    return el('div', { class: `debate-slot ${variant}` },
      island,
      art,
      el('div', { class: 'debate-seat-model' }, seat ? (seat.model || '未知模型') : '空座'),
    )
  }

  function paint() {
    const nodes = [
      el('div', { class: 'debate-cinema-screen' }),
      el('div', { class: 'debate-host-row' }, slotNode(hostSlot, 'host')),
      el('div', { class: 'debate-member-row' }, ...memberSlots.map((slot) => slotNode(slot, 'member'))),
    ]
    if (pickFor) nodes.push(pickerPanel())
    else if (bindFor) {
      const panel = bindPanelFor(bindFor)
      if (panel) nodes.push(panel)
    }
    root.replaceChildren(...nodes)
    counter.textContent = `已入座 ${occupiedIds().length} / ${1 + memberSlotCount} 位`
    if (pickFor || bindFor) {
      requestAnimationFrame(() => {
        root.querySelector('.debate-pick-panel, .debate-bind-panel, .card-bind-panel')
          ?.scrollIntoView({ block: 'nearest' })
      })
    } else {
      restoreScroll()
    }
  }

  paint()
  return {
    node: root,
    counter,
    hostId: () => host,
    selected: () => [host, ...members].filter(Boolean),
    slots: () => ({ host, members: members.slice() }),
    memberCount: () => members.filter(Boolean).length,
    validate: () => {
      const memberCount = members.filter(Boolean).length
      if (architecture === 'project') {
        if (!host && !memberCount) return '至少安排一位成员'
        if (!host) return '主管空缺'
        return ''
      }
      if (memberCount < 2) return host ? '至少安排两位成员' : '至少需要两位成员和一位主持人'
      if (!host) return '主持人空缺'
      return ''
    },
    seatCards: () => Object.fromEntries(
      occupiedIds().filter((id) => binding[id]).map((id) => [id, binding[id]]),
    ),
  }
}
