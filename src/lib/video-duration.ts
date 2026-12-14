import { mp4DurationSeconds } from '@/lib/google-business'

// Lê a duração de um MP4 por URL sem baixar o arquivo todo: o átomo "mvhd" fica
// dentro do "moov", que costuma estar no começo (faststart) ou no fim do arquivo.
// Pede só as pontas com Range. Retorna null se não conseguir (o chamador segue
// como se não soubesse — nunca bloqueia por falta de informação).
const CHUNK = 2 * 1024 * 1024

async function range(url: string, spec: string): Promise<Buffer | null> {
  try {
    const res = await fetch(url, { headers: { Range: spec } })
    if (!res.ok && res.status !== 206) return null
    const buf = Buffer.from(await res.arrayBuffer())
    // Servidor que ignora Range devolve o arquivo inteiro (200): aceita só se for pequeno
    if (res.status === 200 && buf.length > 40 * 1024 * 1024) return null
    return buf
  } catch {
    return null
  }
}

export async function remoteVideoSeconds(url: string): Promise<number | null> {
  const head = await range(url, `bytes=0-${CHUNK - 1}`)
  if (head) {
    const s = mp4DurationSeconds(head)
    if (s != null) return s
  }
  const tail = await range(url, `bytes=-${CHUNK}`)
  if (tail) {
    const s = mp4DurationSeconds(tail)
    if (s != null) return s
  }
  return null
}

/** Limite do Instagram para vídeo de story. */
export const IG_STORY_MAX_SECONDS = 60
