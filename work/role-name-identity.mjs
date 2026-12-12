// Formatting identity only: no occupational aliases, punctuation removal,
// fuzzy matches or scope expansion. Ambiguous persisted names stay separate.
export const roleNameKey=value=>String(value||'').normalize('NFKC').replace(/\s+/gu,'').toLowerCase();
export function uniqueRoleName(requested,names){
  const matches=[...new Set(names)].filter(name=>roleNameKey(name)===roleNameKey(requested));
  return matches.includes(requested)?requested:matches.length===1?matches[0]:requested;
}
