// JSON Pointer (RFC 6901) helpers.

/** @param {string} token */
export function escapeToken(token) {
  return String(token).replace(/~/g, '~0').replace(/\//g, '~1');
}

/** @param {string} token */
export function unescapeToken(token) {
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}

/**
 * Append tokens to a pointer.
 * @param {string} ptr
 * @param {...(string|number)} tokens
 */
export function join(ptr, ...tokens) {
  let out = ptr;
  for (const t of tokens) out += '/' + escapeToken(String(t));
  return out;
}

/** @param {string} ptr */
export function split(ptr) {
  if (ptr === '' || ptr === '#') return [];
  const p = ptr.startsWith('#') ? ptr.slice(1) : ptr;
  if (!p.startsWith('/')) throw new Error(`Invalid JSON pointer: ${ptr}`);
  return p
    .slice(1)
    .split('/')
    .map((t) => unescapeToken(decodeURIComponent(t)));
}

/**
 * Resolve a pointer against a value. Returns undefined when missing.
 * Never follows prototype keys.
 * @param {any} root
 * @param {string} ptr
 */
export function get(root, ptr) {
  let cur = root;
  for (const t of split(ptr)) {
    if (cur === null || typeof cur !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, t)) return undefined;
    cur = cur[t];
  }
  return cur;
}
