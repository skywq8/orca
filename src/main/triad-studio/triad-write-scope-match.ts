export function normalizeScopePath(raw: string): string {
  let path = raw.trim().replaceAll('\\', '/')
  while (path.startsWith('./')) {
    path = path.slice(2)
  }
  return path.replace(/\/+/g, '/')
}

export function hasTraversalSegment(raw: string): boolean {
  return normalizeScopePath(raw).split('/').includes('..')
}

type Token =
  | { readonly kind: 'globstarSlash' | 'globstar' | 'star' }
  | { readonly kind: 'literal'; readonly ch: string }
type EdgeKind = 'eps' | 'any' | 'nonSlash' | 'slash' | 'char'
type Edge = { readonly kind: EdgeKind; readonly ch?: string; readonly to: number }
type Automaton = { readonly edges: Edge[][]; readonly accept: number }

function tokenize(pattern: string): Token[] {
  const tokens: Token[] = []
  let index = 0
  while (index < pattern.length) {
    if (pattern.startsWith('**/', index)) {
      tokens.push({ kind: 'globstarSlash' })
      index += 3
    } else if (pattern.startsWith('**', index)) {
      tokens.push({ kind: 'globstar' })
      index += 2
    } else if (pattern.charAt(index) === '*') {
      tokens.push({ kind: 'star' })
      index += 1
    } else {
      tokens.push({ kind: 'literal', ch: pattern.charAt(index) })
      index += 1
    }
  }
  return tokens
}

function addEdge(edges: Edge[][], from: number, edge: Edge): void {
  const list = edges[from]
  if (list) {
    list.push(edge)
  }
}

function buildAutomaton(raw: string): Automaton {
  const normalized = normalizeScopePath(raw)
  const plain = !normalized.includes('*') && !normalized.endsWith('/')
  const pattern = normalized.endsWith('/') ? `${normalized}**` : normalized
  const edges: Edge[][] = [[]]
  let current = 0
  const nextState = (): number => {
    edges.push([])
    return edges.length - 1
  }
  for (const token of tokenize(pattern)) {
    if (token.kind === 'literal') {
      const to = nextState()
      addEdge(edges, current, { kind: 'char', ch: token.ch, to })
      current = to
      continue
    }
    const to = nextState()
    if (token.kind === 'star') {
      addEdge(edges, current, { kind: 'eps', to })
      addEdge(edges, current, { kind: 'nonSlash', to: current })
    } else if (token.kind === 'globstar') {
      addEdge(edges, current, { kind: 'eps', to })
      addEdge(edges, current, { kind: 'any', to: current })
    } else {
      addEdge(edges, current, { kind: 'eps', to })
      addEdge(edges, current, { kind: 'any', to: current })
      addEdge(edges, current, { kind: 'slash', to })
    }
    current = to
  }
  const accept = nextState()
  addEdge(edges, current, { kind: 'eps', to: accept })
  if (plain) {
    const child = nextState()
    addEdge(edges, current, { kind: 'slash', to: child })
    addEdge(edges, child, { kind: 'any', to: child })
    addEdge(edges, child, { kind: 'eps', to: accept })
  }
  return { edges, accept }
}

function compatible(left: Edge, right: Edge): boolean {
  if (left.kind === 'eps' || right.kind === 'eps') {
    return false
  }
  if (left.kind === 'any' || right.kind === 'any') {
    return true
  }
  if (left.kind === 'nonSlash') {
    return right.kind === 'nonSlash' || (right.kind === 'char' && right.ch !== '/')
  }
  if (right.kind === 'nonSlash') {
    return left.kind === 'char' && left.ch !== '/'
  }
  if (left.kind === 'slash') {
    return right.kind === 'slash' || (right.kind === 'char' && right.ch === '/')
  }
  if (right.kind === 'slash') {
    return left.kind === 'char' && left.ch === '/'
  }
  return left.ch === right.ch
}

export function globsOverlap(left: string, right: string): boolean {
  const a = buildAutomaton(left)
  const b = buildAutomaton(right)
  const width = b.edges.length
  const visited = new Set<number>()
  const queue: [number, number][] = [[0, 0]]
  visited.add(0)
  const enqueue = (i: number, j: number): void => {
    const key = i * width + j
    if (!visited.has(key)) {
      visited.add(key)
      queue.push([i, j])
    }
  }
  while (queue.length > 0) {
    const pair = queue.pop()
    if (!pair) {
      continue
    }
    const [i, j] = pair
    if (i === a.accept && j === b.accept) {
      return true
    }
    const edgesA = a.edges[i] ?? []
    const edgesB = b.edges[j] ?? []
    for (const edgeA of edgesA) {
      if (edgeA.kind === 'eps') {
        enqueue(edgeA.to, j)
      }
    }
    for (const edgeB of edgesB) {
      if (edgeB.kind === 'eps') {
        enqueue(i, edgeB.to)
      }
    }
    for (const edgeA of edgesA) {
      if (edgeA.kind === 'eps') {
        continue
      }
      for (const edgeB of edgesB) {
        if (edgeB.kind !== 'eps' && compatible(edgeA, edgeB)) {
          enqueue(edgeA.to, edgeB.to)
        }
      }
    }
  }
  return false
}
