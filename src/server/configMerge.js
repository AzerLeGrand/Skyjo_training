/**
 * Pure helpers to combine the default configuration (config.default.yml, versioned)
 * with the personal overrides (config.yml, not versioned).
 *
 * Merge rules:
 *  - mappings are merged key by key, recursively;
 *  - a list whose items are all mappings with an "id" (e.g. ai.levels) is merged item by item:
 *    an override item changes only the keys it gives in the default item with the same id,
 *    an item with a new id is appended;
 *  - any other value (scalar, other list) given in the overrides replaces the default.
 *
 * A path is an array of segments: a string for a mapping key, { id } for an item of an id list.
 */

/** True for a plain object (YAML mapping). */
export const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** True for a non-empty list whose items are all mappings with a string or number id. */
export const isIdList = (v) => Array.isArray(v) && v.length > 0 &&
  v.every((x) => isMap(x) && (typeof x.id === 'string' || typeof x.id === 'number'));

/** Deep copy of plain YAML data. */
const clone = (v) => (v === undefined ? undefined : structuredClone(v));

/** Structural equality of plain YAML data. */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isMap(a)) {
    if (!isMap(b)) return false;
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

/** Human-readable path, e.g. ai.levels[expert].menu */
export function formatPath(path) {
  return path.reduce((s, seg) => (typeof seg === 'string' ? (s ? `${s}.${seg}` : seg) : `${s}[${seg.id}]`), '');
}

/**
 * Merge overrides into defaults (neither input is modified).
 * @param {*} base - default value.
 * @param {*} over - override value (undefined = keep the default).
 * @returns {*} merged value.
 */
export function mergeConfig(base, over) {
  if (over === undefined) return clone(base);
  if (isMap(base) && isMap(over)) {
    const out = clone(base);
    for (const [k, v] of Object.entries(over)) out[k] = mergeConfig(base[k], v);
    return out;
  }
  if (isIdList(base) && isIdList(over)) {
    const out = clone(base);
    for (const item of over) {
      const i = out.findIndex((x) => x.id === item.id);
      if (i >= 0) out[i] = mergeConfig(out[i], item);
      else out.push(clone(item));
    }
    return out;
  }
  return clone(over);
}

/**
 * Smallest list of { path, value } such that applying them to `base` gives `user`
 * (for the parts `user` defines; nothing can be removed through overrides).
 * @returns {{ path: Array, value: * }[]}
 */
export function diffEntries(base, user, path = []) {
  if (isMap(base) && isMap(user)) {
    return Object.entries(user).flatMap(([k, v]) =>
      (Object.hasOwn(base, k) ? diffEntries(base[k], v, [...path, k]) : [{ path: [...path, k], value: clone(v) }]));
  }
  if (isIdList(base) && isIdList(user)) {
    return user.flatMap((item) => {
      const b = base.find((x) => x.id === item.id);
      const p = [...path, { id: item.id }];
      if (!b) return [{ path: p, value: clone(item) }];
      return Object.entries(item).filter(([k]) => k !== 'id').flatMap(([k, v]) =>
        (Object.hasOwn(b, k) ? diffEntries(b[k], v, [...p, k]) : [{ path: [...p, k], value: clone(v) }]));
    });
  }
  return deepEqual(base, user) ? [] : [{ path, value: clone(user) }];
}

/**
 * Value at a path, or undefined if the path does not exist.
 */
export function getAt(obj, path) {
  let cur = obj;
  for (const seg of path) {
    if (typeof seg === 'string') {
      if (!isMap(cur) || !Object.hasOwn(cur, seg)) return undefined;
      cur = cur[seg];
    } else {
      if (!Array.isArray(cur)) return undefined;
      cur = cur.find((x) => isMap(x) && x.id === seg.id);
      if (cur === undefined) return undefined;
    }
  }
  return cur;
}

/**
 * Build an overrides object from { path, value } entries (inverse of diffEntries).
 */
export function buildFromEntries(entries) {
  const root = {};
  for (const { path, value } of entries) {
    let cur = root;
    path.forEach((seg, i) => {
      const last = i === path.length - 1;
      const nextIsId = !last && typeof path[i + 1] !== 'string';
      if (typeof seg === 'string') {
        if (last) cur[seg] = clone(value);
        else cur = cur[seg] ??= nextIsId ? [] : {};
      } else {
        let item = cur.find((x) => x.id === seg.id);
        if (!item) { item = { id: seg.id }; cur.push(item); }
        if (last) Object.assign(item, clone(value));
        else cur = item;
      }
    });
  }
  return root;
}

/**
 * Paths defined in the overrides that do not exist in the defaults (typo or removed setting).
 * New items of an id list are not reported: adding one is allowed.
 */
export function unknownPaths(base, over, path = []) {
  if (!isMap(over)) return [];
  return Object.entries(over).flatMap(([k, v]) => {
    const p = [...path, k];
    if (!isMap(base) || !Object.hasOwn(base, k)) return [p];
    if (isMap(base[k])) return unknownPaths(base[k], v, p);
    if (isIdList(base[k]) && isIdList(v)) {
      return v.flatMap((item) => {
        const b = base[k].find((x) => x.id === item.id);
        return b ? unknownPaths(b, item, [...p, { id: item.id }]) : [];
      });
    }
    return [];
  });
}
