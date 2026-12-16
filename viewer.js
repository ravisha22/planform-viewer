const utf8 = new TextEncoder()
const decode = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes)

function status(title, message) {
  document.querySelector('h1').textContent = title
  document.querySelector('p').textContent = message
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('planform-private', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('designs')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Storage unavailable'))
  })
}

function storage(db, id, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('designs', value ? 'readwrite' : 'readonly')
    const store = tx.objectStore('designs')
    const request = value ? store.put(value, id) : store.get(id)
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error)
  })
}

function cipher(iv, context) {
  return { name: 'AES-GCM', iv, additionalData: utf8.encode(`planform:${context}:v1`) }
}
async function decrypt(key, bytes, context) {
  return decode(await crypto.subtle.decrypt(cipher(bytes.slice(0, 12), context), key, bytes.slice(12)))
}
async function privateStore(key, id) {
  const db = await openDatabase()
  const saved = await storage(db, id)
  const initial = saved ? await decrypt(key, saved, 'design') : null
  let pending = Promise.resolve()
  return Object.freeze({
    initial,
    save(text) {
      // Keep successive edits in order even if an earlier write failed.
      pending = pending.catch(() => {}).then(async () => {
        const iv = crypto.getRandomValues(new Uint8Array(12))
        const bytes = await crypto.subtle.encrypt(cipher(iv, 'design'), key, utf8.encode(text))
        const value = new Uint8Array(12 + bytes.byteLength)
        value.set(iv); value.set(new Uint8Array(bytes), 12)
        await storage(db, id, value)
      })
      return pending
    },
  })
}

async function openViewer() {
  const fragment = location.hash.slice(1)
  if (!fragment) return
  history.replaceState(null, '', location.pathname)
  if (self !== top || !/^[a-zA-Z0-9_-]{43}$/.test(fragment)) return
  if (!crypto.subtle) {
    status('Secure browser required', 'Use the original HTTPS link in a current browser.')
    return
  }
  status('Opening your design…', 'Decrypting in this browser.')
  const raw = Uint8Array.from(atob(fragment.replaceAll('-', '+').replaceAll('_', '/') + '='), c => c.charCodeAt(0))
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt', 'encrypt'])
  const id = new Uint8Array(await crypto.subtle.digest('SHA-256', raw))
  raw.fill(0)
  const response = await fetch('./app.bin', { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!response.ok) throw new Error('Unavailable')
  const html = await decrypt(key, new Uint8Array(await response.arrayBuffer()), 'app')
  try {
    window.planformStore = await privateStore(key, id)
  } catch {
    // Never fall back to writing an unencrypted design on the public origin.
    window.planformStore = null
  }
  const frame = document.createElement('iframe')
  frame.title = 'Private design'
  frame.allowFullscreen = true
  frame.referrerPolicy = 'no-referrer'
  frame.srcdoc = html
  document.body.replaceChildren(frame)
}
openViewer().catch(() => {
  status('Unable to open the design', 'Check your connection and reopen the complete original link. Reloading without the key won’t unlock it.')
})
