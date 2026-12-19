// Cifrado local con PIN (WebCrypto, sin dependencias).
// Clave: PBKDF2-SHA256 sobre el PIN con sal aleatoria → AES-GCM 256.
// Lo guardado es un sobre { enc, iter, salt, iv, data } en base64; sin el PIN no se puede leer.
const ITER = 600000;
const te = new TextEncoder();
const td = new TextDecoder();
function b64(buf) {
  const u = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const isEnvelope = (x) => !!x && x.enc === 1 && typeof x.data === 'string';

export function newSalt() {
  return crypto.getRandomValues(new Uint8Array(16));
}

export async function deriveKey(pin, salt, iter = ITER) {
  const base = await crypto.subtle.importKey('raw', te.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// session = { key, salt, iter }
export async function encryptText(text, session) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, session.key, te.encode(text));
  return { enc: 1, iter: session.iter, salt: b64(session.salt), iv: b64(iv), data: b64(data) };
}

// Devuelve { text, session } o lanza Error('PIN incorrecto')
export async function decryptEnvelope(env, pin) {
  const salt = unb64(env.salt);
  const key = await deriveKey(pin, salt, env.iter);
  try {
    const buf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv) }, key, unb64(env.data));
    return { text: td.decode(buf), session: { key, salt, iter: env.iter } };
  } catch {
    throw new Error('PIN incorrecto');
  }
}

// Descifra con la clave de una sesión abierta (sin volver a derivarla del PIN)
export async function decryptWithSession(env, session) {
  const buf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv) }, session.key, unb64(env.data));
  return td.decode(buf);
}

export async function newSession(pin, iter = ITER) {
  const salt = newSalt();
  return { key: await deriveKey(pin, salt, iter), salt, iter };
}
