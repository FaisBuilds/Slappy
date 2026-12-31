type SoundPool = {
  getNext: () => string
  add: (path: string) => void
}

function shuffleArray(array: string[]): string[] {
  const shuffled = [...array]

  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))

    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }

  return shuffled
}

export function createSoundPool(initialPaths: string[]): SoundPool {
  if (initialPaths.length === 0) {
    throw new Error('Sound pool requires at least one sound path')
  }

  const allPaths = [...new Set(initialPaths)]
  let queue: string[] = []
  let lastPlayed: string | null = null

  const refillQueue = () => {
    const shuffled = shuffleArray(allPaths)

    if (
      allPaths.length > 1 &&
      lastPlayed &&
      shuffled[0] === lastPlayed
    ) {
      const swapIndex = shuffled.findIndex(
        (path) => path !== lastPlayed
      )

      if (swapIndex > 0) {
        ;[shuffled[0], shuffled[swapIndex]] = [
          shuffled[swapIndex],
          shuffled[0],
        ]
      }
    }

    queue = shuffled
  }

  refillQueue()

  return {
    add(path: string) {
      if (allPaths.includes(path)) return
      allPaths.push(path)
      const insertAt = Math.floor(Math.random() * (queue.length + 1))
      queue.splice(insertAt, 0, path)
    },

    getNext() {
      if (queue.length === 0) {
        refillQueue()
      }

      const nextSound = queue.shift()

      if (!nextSound) {
        return allPaths[0]
      }

      lastPlayed = nextSound

      return nextSound
    },
  }
}
