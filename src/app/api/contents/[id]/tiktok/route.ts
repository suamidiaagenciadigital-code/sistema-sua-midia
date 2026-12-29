import { NextRequest, NextResponse } from 'next/server'
import { postContentToTikTok, type TikTokPostOptions } from '@/lib/tiktok-publish'

// Baixa o vídeo e sobe em partes para o TikTok; depois acompanha o processamento
export const maxDuration = 300
export const dynamic = 'force-dynamic'

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: contentId } = await params

  // Escolhas feitas na tela de postagem (exigência do TikTok: a pessoa decide
  // título, visibilidade, interações e divulgação comercial antes de enviar).
  const body = (await req.json().catch(() => ({}))) as TikTokPostOptions
  const { status, body: result } = await postContentToTikTok(contentId, {
    mode: body.mode,
    title: body.title,
    privacy_level: body.privacy_level,
    disable_comment: body.disable_comment,
    disable_duet: body.disable_duet,
    disable_stitch: body.disable_stitch,
    commercial: body.commercial,
  })
  return NextResponse.json(result, { status })
}
