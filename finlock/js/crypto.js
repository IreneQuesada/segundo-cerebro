// Descifrado del .enc en el navegador — misma lógica que crypto.js de FinLock
// Formatos (ver crypto.js del escritorio, que es la referencia):
//   v2 (actual):  [ "HCEF" 4 B ][ versión = 2, 1 B ][ iteraciones PBKDF2, uint32 BE ][ salt 16 B ][ IV 12 B ][ AES-GCM(gzip(SQLite)) ]
//   v1 (antiguo): [ salt 16 B ][ IV 12 B ][ AES-GCM(gzip(SQLite)) ]   — 310.000 iteraciones
// Un v1 cuyo salt empiece por casualidad como la cabecera v2 se reconoce igual:
// si como v2 no descifra, se prueba como v1.

const SALT_LEN = 16
const IV_LEN   = 12
const MAGIA    = [0x48, 0x43, 0x45, 0x46]   // "HCEF"
const CAB_V2   = MAGIA.length + 1 + 4
const ITERS_V1 = 310_000

async function deriveKey(password, salt, iteraciones) {
  const enc = new TextEncoder()
  const keyMaterial = await crypto.subtle.importKey(
    'raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, hash: 'SHA-256', iterations: iteraciones },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false, ['decrypt']
  )
}

function partesEnc(bytes, formato) {
  if (formato === 2) {
    const iters = new DataView(bytes.buffer, bytes.byteOffset + 5, 4).getUint32(0, false)
    const s = CAB_V2
    return { iters, salt: bytes.slice(s, s + SALT_LEN), iv: bytes.slice(s + SALT_LEN, s + SALT_LEN + IV_LEN), ct: bytes.slice(s + SALT_LEN + IV_LEN) }
  }
  return { iters: ITERS_V1, salt: bytes.slice(0, SALT_LEN), iv: bytes.slice(SALT_LEN, SALT_LEN + IV_LEN), ct: bytes.slice(SALT_LEN + IV_LEN) }
}

async function gunzip(data) {
  const ds     = new DecompressionStream('gzip')
  const writer = ds.writable.getWriter()
  const reader = ds.readable.getReader()
  writer.write(data)
  writer.close()
  const chunks = []
  let total = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    chunks.push(value)
    total += value.length
  }
  const out = new Uint8Array(total)
  let off = 0
  for (const c of chunks) { out.set(c, off); off += c.length }
  return out
}

async function abrirEnc(fileBytes, password) {
  const esV2 = fileBytes.length > CAB_V2 && MAGIA.every((b, i) => fileBytes[i] === b) && fileBytes[4] === 2
  let ultimoError
  for (const formato of esV2 ? [2, 1] : [1]) {
    const p = partesEnc(fileBytes, formato)
    if (p.iters < 1000 || p.iters > 50_000_000) { ultimoError = new Error('Cabecera no válida'); continue }
    try {
      const key       = await deriveKey(password, p.salt, p.iters)
      const plaintext = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: p.iv }, key, p.ct))
      return gunzip(plaintext)
    } catch (err) {
      ultimoError = err
    }
  }
  throw ultimoError
}
