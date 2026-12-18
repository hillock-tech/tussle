// Which agents take part in a session. Every configured agent is on by default,
// Settings can turn some off, and at least two always stay on so there is a reviewer.
export const minimum = 2
export const maximum = 3

// Configured agents minus the ones turned off, in registry order. If turning
// agents off would leave fewer than two, the setting is ignored.
export function active<A extends string>(configured: readonly A[], off: readonly A[] = []): A[] {
  const on = configured.filter((a) => !off.includes(a))
  return (on.length >= minimum ? on : [...configured]).slice(0, maximum)
}

// Turn one agent on or off. Throws instead of dropping below two active agents.
export function toggle<A extends string>(current: readonly A[], a: A, order: readonly A[]): A[] {
  if (current.includes(a)) {
    if (current.length <= minimum) throw Error('Keep at least ' + minimum + ' agents on.')
    return current.filter((x) => x !== a)
  }
  if (current.length >= maximum) throw Error('At most ' + maximum + ' agents can be on.')
  return order.filter((x) => x === a || current.includes(x))
}

export const others = <A extends string>(a: A, set: readonly A[]) => set.filter((x) => x !== a)

// The agent after `a` in the active set, wrapping around. Used for reviewers and
// for cycling through agent panels. With two agents this is simply the other one.
export function next<A extends string>(a: A, set: readonly A[]): A {
  const i = set.indexOf(a)
  return set[(i + 1) % set.length]
}

export const title = (a: string) => a.charAt(0).toUpperCase() + a.slice(1)
