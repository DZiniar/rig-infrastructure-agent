const money = (cents, currency = 'EUR') =>
  new Intl.NumberFormat('en-IE', { style: 'currency', currency }).format(
    (Number(cents) || 0) / 100,
  )

const state = {
  products: [],
  cart: new Map(),
  lastLogKey: '',
}

const els = {
  products: document.querySelector('#products'),
  catalogStatus: document.querySelector('#catalog-status'),
  cartItems: document.querySelector('#cart-items'),
  cartCount: document.querySelector('#cart-count'),
  cartTotal: document.querySelector('#cart-total'),
  cartEmpty: document.querySelector('#cart-empty'),
  form: document.querySelector('#checkout'),
  customer: document.querySelector('#customer'),
  card: document.querySelector('#card'),
  checkoutButton: document.querySelector('#checkout-button'),
  checkoutStatus: document.querySelector('#checkout-status'),
  ordersBody: document.querySelector('#orders-body'),
  logList: document.querySelector('#log-list'),
}

async function getJson(path) {
  const response = await fetch(path, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`${response.status} ${path}`)
  return response.json()
}

function setStatus(message, tone) {
  els.checkoutStatus.hidden = !message
  els.checkoutStatus.textContent = message ?? ''
  if (tone) els.checkoutStatus.dataset.tone = tone
  else delete els.checkoutStatus.dataset.tone
}

function renderProducts() {
  els.products.replaceChildren()
  for (const product of state.products) {
    const card = document.createElement('article')
    card.className = 'product'

    const name = document.createElement('span')
    name.className = 'product-name'
    name.textContent = product.name

    const sku = document.createElement('span')
    sku.className = 'product-sku'
    sku.textContent = product.sku

    const row = document.createElement('div')
    row.className = 'product-row'

    const price = document.createElement('span')
    price.className = 'price'
    price.textContent = money(product.priceCents, product.currency)

    const add = document.createElement('button')
    add.type = 'button'
    add.textContent = 'Add to cart'
    add.addEventListener('click', () => addToCart(product.sku))

    row.append(price, add)
    card.append(name, sku, row)
    els.products.append(card)
  }
}

function addToCart(sku) {
  const entry = state.cart.get(sku) ?? { sku, qty: 0 }
  entry.qty += 1
  state.cart.set(sku, entry)
  renderCart()
}

function changeQty(sku, delta) {
  const entry = state.cart.get(sku)
  if (!entry) return
  entry.qty += delta
  if (entry.qty <= 0) state.cart.delete(sku)
  renderCart()
}

function productFor(sku) {
  return state.products.find((product) => product.sku === sku)
}

function cartLines() {
  const lines = []
  for (const entry of state.cart.values()) {
    const product = productFor(entry.sku)
    if (!product) continue
    lines.push({ ...entry, product })
  }
  return lines
}

function renderCart() {
  const lines = cartLines()
  els.cartItems.replaceChildren()

  for (const line of lines) {
    const item = document.createElement('li')

    const label = document.createElement('span')
    label.textContent = line.product.name

    const qty = document.createElement('span')
    qty.className = 'qty'

    const minus = document.createElement('button')
    minus.type = 'button'
    minus.textContent = '−'
    minus.setAttribute('aria-label', `Remove one ${line.product.name}`)
    minus.addEventListener('click', () => changeQty(line.sku, -1))

    const count = document.createElement('span')
    count.textContent = String(line.qty)

    const plus = document.createElement('button')
    plus.type = 'button'
    plus.textContent = '+'
    plus.setAttribute('aria-label', `Add one ${line.product.name}`)
    plus.addEventListener('click', () => changeQty(line.sku, 1))

    const right = document.createElement('span')
    right.textContent = money(
      line.product.priceCents * line.qty,
      line.product.currency,
    )

    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'remove'
    remove.textContent = 'Remove'
    remove.addEventListener('click', () => {
      state.cart.delete(line.sku)
      renderCart()
    })

    qty.append(minus, count, plus)
    item.append(label, qty, right, remove)
    els.cartItems.append(item)
  }

  const total = lines.reduce(
    (sum, line) => sum + line.product.priceCents * line.qty,
    0,
  )
  const count = lines.reduce((sum, line) => sum + line.qty, 0)
  els.cartTotal.textContent = money(total)
  els.cartCount.textContent = `${count} item${count === 1 ? '' : 's'}`
  els.cartEmpty.hidden = lines.length > 0
  els.checkoutButton.disabled = lines.length === 0
}

async function checkout(event) {
  event.preventDefault()
  const lines = cartLines()
  if (lines.length === 0) return

  els.checkoutButton.disabled = true
  setStatus('Placing order…')

  try {
    const response = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customer: els.customer.value.trim() || 'guest@example.test',
        card: els.card.value,
        items: lines.map((line) => ({ sku: line.sku, qty: line.qty })),
      }),
    })
    const order = await response.json()
    if (!response.ok) throw new Error(order.error ?? `HTTP ${response.status}`)

    if (order.status === 'paid') {
      setStatus(`Order ${order.id} paid. Confirmation sent to ${order.customer}.`, 'ok')
      state.cart.clear()
      renderCart()
    } else {
      setStatus(
        `Payment failed for order ${order.id} (${order.failureCode ?? 'declined'}).`,
        'warn',
      )
    }
    await loadOrders()
    await loadLogs()
  } catch (error) {
    setStatus(`Checkout failed: ${error.message}`, 'error')
  } finally {
    els.checkoutButton.disabled = state.cart.size === 0
  }
}

function cell(row, text, className) {
  const td = document.createElement('td')
  if (className) td.className = className
  td.textContent = text
  row.append(td)
  return td
}

function renderOrders(orders) {
  els.ordersBody.replaceChildren()
  if (orders.length === 0) {
    const row = document.createElement('tr')
    const td = cell(row, 'No orders yet.')
    td.colSpan = 6
    td.className = 'muted'
    els.ordersBody.append(row)
    return
  }

  for (const order of orders) {
    const row = document.createElement('tr')
    cell(row, order.id)
    cell(row, order.customer)
    cell(
      row,
      order.items.map((item) => `${item.qty}× ${item.name}`).join(', '),
    )
    cell(row, money(order.totalCents, order.currency))

    const status = document.createElement('td')
    const tag = document.createElement('span')
    tag.className = 'tag'
    tag.dataset.state = order.status
    tag.textContent = order.status.replaceAll('_', ' ')
    status.append(tag)
    row.append(status)

    cell(row, new Date(order.createdAt).toLocaleTimeString(), 'muted')
    els.ordersBody.append(row)
  }
}

function logRow(event, now) {
  const item = document.createElement('li')

  const time = document.createElement('span')
  time.className = 'log-time'
  const stamp = event.receivedAt ?? event.ts
  time.textContent = stamp
    ? new Date(stamp).toLocaleTimeString()
    : now.toLocaleTimeString()

  const service = document.createElement('span')
  service.className = 'log-service'
  service.textContent = event.service

  const message = document.createElement('span')
  message.className = 'log-message'

  const level = document.createElement('span')
  level.className = 'log-level'
  level.dataset.level = event.level
  level.textContent = event.level

  message.append(level, document.createTextNode(event.message))
  item.append(time, service, message)
  return item
}

function renderLogs(events) {
  const key = events.map((event) => event.id ?? event.receivedAt).join('|')
  if (key === state.lastLogKey) return
  state.lastLogKey = key

  const now = new Date()
  els.logList.replaceChildren()
  const recent = events.slice(-14).reverse()
  if (recent.length === 0) {
    const item = document.createElement('li')
    item.className = 'muted'
    item.textContent = 'No events yet.'
    els.logList.append(item)
    return
  }
  for (const event of recent) els.logList.append(logRow(event, now))
}

async function loadProducts() {
  try {
    const body = await getJson('/api/products')
    state.products = body.products ?? []
    els.catalogStatus.textContent = `${state.products.length} products`
    renderProducts()
    renderCart()
  } catch (error) {
    els.catalogStatus.textContent = 'unavailable'
    els.products.textContent = `Catalog unavailable: ${error.message}`
  }
}

async function loadOrders() {
  try {
    const body = await getJson('/api/orders')
    renderOrders(body.orders ?? [])
  } catch (error) {
    els.ordersBody.replaceChildren()
    const row = document.createElement('tr')
    const td = cell(row, `Orders unavailable: ${error.message}`)
    td.colSpan = 6
    els.ordersBody.append(row)
  }
}

async function loadLogs() {
  try {
    const body = await getJson('/api/logs?limit=14')
    renderLogs(body.events ?? [])
  } catch {
    // The activity panel is best effort; the order flow is the primary path.
  }
}

els.form.addEventListener('submit', checkout)

loadProducts()
loadOrders()
loadLogs()
setInterval(loadOrders, 5000)
setInterval(loadLogs, 5000)
