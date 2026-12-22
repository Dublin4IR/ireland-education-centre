// How crawlers read the rules (RFC 9309): the longest rule that starts the address wins, and allow wins a tie.
// Enough for plain prefixes; our rules use no * or $.
export const allowed = (rules: { allow: string[]; disallow: string[] }, path: string) => {
  const longest = (list: string[]) => Math.max(-1, ...list.filter((r) => path.startsWith(r)).map((r) => r.length))
  return longest(rules.allow) >= longest(rules.disallow)
}
