/** Photo preparation for the vision model. */

/** Largest size that fits in a max x max box, never upscaling. */
export function fitWithin(width: number, height: number, max: number): { width: number; height: number } {
  const longest = Math.max(width, height)
  if (longest <= max || longest === 0) return { width, height }
  const scale = max / longest
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

export function fileToBase64(file: Blob): Promise<{ base64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = reader.result as string
      const [header, base64] = result.split(',')
      const mimeType = header.replace('data:', '').replace(';base64', '')
      resolve({ base64, mimeType })
    }
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

async function loadBitmap(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() }
    } catch {
      // fall through to <img>
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('image-decode-failed'))
      el.src = url
    })
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => {} }
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * Shrinks a photo to at most maxDim pixels on its long side and re-encodes it
 * as JPEG. A phone photo goes from several MB to roughly 150 kB, which makes
 * the upload fast and costs fewer image tokens, with no loss the model notices.
 * Falls back to the original file if the browser cannot decode it.
 */
export async function prepareImage(file: Blob, maxDim = 1024, quality = 0.85): Promise<{ base64: string; mimeType: string }> {
  try {
    const bmp = await loadBitmap(file)
    try {
      const { width, height } = fitWithin(bmp.width, bmp.height, maxDim)
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('no-canvas')
      ctx.drawImage(bmp.source, 0, 0, width, height)
      const dataUrl = canvas.toDataURL('image/jpeg', quality)
      const base64 = dataUrl.split(',')[1]
      if (!base64) throw new Error('encode-failed')
      return { base64, mimeType: 'image/jpeg' }
    } finally {
      bmp.close()
    }
  } catch {
    return fileToBase64(file)
  }
}
